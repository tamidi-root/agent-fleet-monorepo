import { Register } from "@clairejs/core";
import { AbstractDbAdapter } from "@clairejs/orm";
import { AbstractService } from "@clairejs/server";

import {
    Agent,
    AgentStatus,
    AdminAttentionReason,
    type AdminAttentionItem,
    type AdminOverview,
    type AdminTenantDetail,
    type AdminTenantRow,
    AdminTenantStatus,
    billStateOf,
    Computer,
    ComputerStatus,
    PRICE_PER_COMPUTER_MONTH_CENTS,
    PRICE_PER_MEMBER_MONTH_CENTS,
    Project,
    type SystemSetting,
    Tenant,
    TenantBill,
    User,
} from "common";

import { Errors } from "../utils/errors";
import { type BilledPeriod, monthOf, projectMonth } from "./admin-billing";
import { AgentPeriodService } from "./agent-period-service";
import { SystemSettingService } from "./system-setting-service";

const DEFAULT_MAX_AGENTS = 25;
//-- the tenant page shows the last year of bills
const ISSUED_BILLS_SHOWN = 12;
const DEFAULT_MAX_COMPUTERS = 10;
const DEFAULT_REQUESTS_PER_MIN = 60;

//-- What the platform admin may know about a tenant (design notes §14a): the account and counts.
//-- Agents and computers are read with a projection of ids, status and dates only (never names), and only
//-- counts leave this service.
interface TenantCounts {
    agents: number;
    agentsReady: number;
    agentCreatedAt: number[];
    //-- per member: its active periods this month (what members are billed for)
    memberPeriods: BilledPeriod[][];
    //-- registered computers (online or offline)
    computers: number;
    computersOnline: number;
    //-- every computer that was registered, until its removal
    computerPeriods: BilledPeriod[];
}

@Register()
export class AdminTenantService extends AbstractService {
    constructor(
        protected readonly db: AbstractDbAdapter,
        private readonly systemSettingService: SystemSettingService,
        private readonly periodService: AgentPeriodService,
    ) {
        super(db);
    }

    private status(tenant: Pick<Tenant, "suspended">, counts: TenantCounts) {
        if (tenant.suspended) {
            return AdminTenantStatus.SUSPENDED;
        }
        return counts.agentsReady < counts.agents || !counts.computers ? AdminTenantStatus.ONBOARDING : AdminTenantStatus.ACTIVE;
    }

    //-- members' periods from `from` (default: this month's start; a bill of a past month passes that month's)
    async countsByTenant(tenantIds: string[], from = monthOf(Date.now()).start) {
        const [agents, computers] = await Promise.all([
            this.db
                .use(Agent)
                .getRecords({ _in: { tenantId: tenantIds } }, { projection: ["tenantId", "status", "computerId", "createdAt"] }),
            this.db
                .use(Computer)
                .getRecords({ _in: { tenantId: tenantIds } }, { projection: ["tenantId", "status", "registeredAt", "removedAt"] }),
        ]);

        const counts = new Map<string, TenantCounts>(
            tenantIds.map((id) => [id, { agents: 0, agentsReady: 0, agentCreatedAt: [], memberPeriods: [], computers: 0, computersOnline: 0, computerPeriods: [] }]),
        );

        for (const agent of agents) {
            const entry = counts.get(String(agent.tenantId));
            if (!entry || agent.status === AgentStatus.DELETED) continue;
            entry.agents++;
            entry.agentCreatedAt.push(agent.createdAt);
            if (agent.computerId) entry.agentsReady++;
        }

        for (const computer of computers) {
            const entry = counts.get(String(computer.tenantId));
            if (!entry) continue;
            if (computer.status === ComputerStatus.ONLINE || computer.status === ComputerStatus.OFFLINE) entry.computers++;
            if (computer.status === ComputerStatus.ONLINE) entry.computersOnline++;
            //-- billed from registration to removal; an invitation that was never used has no registeredAt
            if (computer.registeredAt) entry.computerPeriods.push({ start: computer.registeredAt, end: computer.removedAt });
        }

        //-- billed time: only active periods (not deactivated, until deleted)
        for (const { tenantId, periods } of (await this.periodService.byAgent(tenantIds, from)).values()) {
            counts.get(String(tenantId))?.memberPeriods.push(periods);
        }

        return counts;
    }

    private async ownerEmails(tenants: Tenant[]) {
        const owners = await this.db.use(User).getByIds(
            tenants.map((tenant) => tenant.ownerId),
            { projection: ["id", "email"] },
        );
        return new Map(owners.map((owner) => [String(owner.id), owner.email]));
    }

    prices(settings?: SystemSetting) {
        return {
            pricePerMemberCents: settings?.PRICE_PER_MEMBER_CENTS ?? PRICE_PER_MEMBER_MONTH_CENTS,
            pricePerComputerCents: settings?.PRICE_PER_COMPUTER_CENTS ?? PRICE_PER_COMPUTER_MONTH_CENTS,
            invoiceDay: settings?.INVOICE_DAY ?? 1,
        };
    }

    async listTenants(): Promise<AdminTenantRow[]> {
        const tenants = await this.db.use(Tenant).getRecords({}, { order: [{ createdAt: "desc" }] });
        if (!tenants.length) {
            return [];
        }

        const [counts, owners] = await Promise.all([this.countsByTenant(tenants.map((tenant) => tenant.id)), this.ownerEmails(tenants)]);

        return tenants.map((tenant) => {
            const count = counts.get(tenant.id)!;
            return {
                id: tenant.id,
                name: tenant.name,
                ownerEmail: owners.get(String(tenant.ownerId)) || "",
                createdAt: tenant.createdAt,
                agents: count.agents,
                agentsReady: count.agentsReady,
                computers: count.computers,
                status: this.status(tenant, count),
                ...(tenant.restrictedAt && { restricted: true }),
            };
        });
    }

    async getOverview(): Promise<AdminOverview> {
        const now = Date.now();
        const month = monthOf(now);
        const [tenants, settings] = await Promise.all([
            this.db.use(Tenant).getRecords({}, { projection: ["id", "name", "suspended", "createdAt"], order: [{ createdAt: "desc" }] }),
            this.systemSettingService.getSettings(),
        ]);
        const counts = tenants.length ? await this.countsByTenant(tenants.map((tenant) => tenant.id)) : new Map<string, TenantCounts>();
        const prices = this.prices(settings);

        const overview: AdminOverview = {
            tenants: tenants.length,
            tenantsActive: 0,
            tenantsOnboarding: 0,
            tenantsSuspended: 0,
            agents: 0,
            agentsReady: 0,
            computers: 0,
            computersOnline: 0,
            computersOffline: 0,
            month: month.start,
            billingCents: 0,
            billingTenants: 0,
            attention: [],
            newTenants: tenants.filter((tenant) => tenant.createdAt >= month.start).length,
            agentsHired: 0,
        };

        const attention: AdminAttentionItem[] = [];

        for (const tenant of tenants) {
            const count = counts.get(tenant.id)!;
            const status = this.status(tenant, count);

            if (status === AdminTenantStatus.SUSPENDED) overview.tenantsSuspended++;
            else if (status === AdminTenantStatus.ONBOARDING) overview.tenantsOnboarding++;
            else overview.tenantsActive++;

            overview.agents += count.agents;
            overview.agentsReady += count.agentsReady;
            overview.computers += count.computers;
            overview.computersOnline += count.computersOnline;
            overview.agentsHired += count.agentCreatedAt.filter((createdAt) => createdAt >= month.start).length;

            const bill = projectMonth({
                now,
                tenantCreatedAt: tenant.createdAt,
                memberPeriods: count.memberPeriods,
                computerPeriods: count.computerPeriods,
                ...prices,
            });
            overview.billingCents += bill.totalCents;
            if (bill.totalCents > 0) overview.billingTenants++;

            const item = { id: tenant.id, name: tenant.name, createdAt: tenant.createdAt };
            if (tenant.suspended) {
                attention.push({ ...item, reason: AdminAttentionReason.SUSPENDED, count: 0 });
            } else if (count.agents > count.agentsReady) {
                attention.push({ ...item, reason: AdminAttentionReason.NO_COMPUTER, count: count.agents - count.agentsReady });
            } else if (!count.agents) {
                attention.push({ ...item, reason: AdminAttentionReason.NO_AGENTS, count: 0 });
            }
        }

        overview.computersOffline = overview.computers - overview.computersOnline;
        //-- onboarding first, then tenants without agents, then suspended
        const order = [AdminAttentionReason.NO_COMPUTER, AdminAttentionReason.NO_AGENTS, AdminAttentionReason.SUSPENDED];
        overview.attention = attention.sort((a, b) => order.indexOf(a.reason) - order.indexOf(b.reason)).slice(0, 6);

        return overview;
    }

    async requireTenant(id: string) {
        const tenant = await this.db.use(Tenant).getById(id).catch(() => undefined);
        if (!tenant) {
            throw Errors.NOT_FOUND("Tenant not found");
        }
        return tenant;
    }

    async getDetail(id: string): Promise<AdminTenantDetail> {
        const tenant = await this.requireTenant(id);
        const [counts, owners, projects, settings, bills] = await Promise.all([
            this.countsByTenant([tenant.id]),
            this.ownerEmails([tenant]),
            this.db.use(Project).count({ _eq: { tenantId: tenant.id } }),
            this.systemSettingService.getSettings(),
            this.db.use(TenantBill).getRecords({ _eq: { tenantId: tenant.id } }, { order: [{ periodStart: "desc" }], limit: ISSUED_BILLS_SHOWN }),
        ]);
        const now = Date.now();
        const count = counts.get(tenant.id)!;
        const prices = this.prices(settings);

        return {
            id: tenant.id,
            name: tenant.name,
            emailDomain: tenant.emailDomain,
            ownerEmail: owners.get(String(tenant.ownerId)) || "",
            createdAt: tenant.createdAt,
            status: this.status(tenant, count),
            ...(tenant.restrictedAt && { restrictedAt: tenant.restrictedAt }),
            agents: count.agents,
            computers: count.computers,
            projects,
            limits: {
                maxAgents: tenant.maxAgents ?? undefined,
                maxComputers: tenant.maxComputers ?? undefined,
                requestsPerMinPerAgent: tenant.requestsPerMinPerAgent ?? undefined,
                defaultMaxAgents: settings?.MAX_AGENTS_PER_TENANT ?? DEFAULT_MAX_AGENTS,
                defaultMaxComputers: settings?.MAX_COMPUTERS_PER_TENANT ?? DEFAULT_MAX_COMPUTERS,
                defaultRequestsPerMinPerAgent: settings?.RATE_REQUESTS_PER_MIN_PER_AGENT ?? DEFAULT_REQUESTS_PER_MIN,
            },
            billing: [
                projectMonth({
                    now,
                    tenantCreatedAt: tenant.createdAt,
                    memberPeriods: count.memberPeriods,
                    computerPeriods: count.computerPeriods,
                    ...prices,
                }),
                ...bills.map((bill) => ({
                    start: bill.periodStart,
                    end: bill.periodEnd,
                    fromCreateDate: tenant.createdAt > bill.periodStart,
                    members: bill.members,
                    memberDays: bill.memberDays,
                    memberCents: bill.memberCents,
                    computers: bill.computers,
                    computerDays: bill.computerDays,
                    computerCents: bill.computerCents,
                    totalCents: bill.totalCents,
                    issuesAt: bill.issuedAt,
                    inProgress: false,
                    billId: bill.id,
                    number: bill.number,
                    state: billStateOf(bill, now),
                    storageCents: bill.storageCents,
                    vatCents: bill.vatCents,
                    totalQuote: bill.totalQuote,
                    currency: bill.currency,
                    dueAt: bill.dueAt,
                    ...(bill.paidAt && { paidAt: bill.paidAt }),
                })),
            ],
            pricePerMemberCents: prices.pricePerMemberCents,
            pricePerComputerCents: prices.pricePerComputerCents,
        };
    }
}
