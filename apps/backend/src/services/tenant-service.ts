import { HttpMethod, Register } from "@clairejs/core";
import { AbstractDbAdapter, type ITransaction } from "@clairejs/orm";
import { AbstractService, type HttpRequest } from "@clairejs/server";

import {
    Agent,
    AgentStatus,
    AiProvider,
    AiProviderStatus,
    AiProviderType,
    Attention,
    AttentionState,
    Computer,
    ComputerStatus,
    Connector,
    ConnectorStatus,
    DEFAULT_AGENT_BUDGET_CENTS,
    MemorySetting,
    Project,
    SignInState,
    Tenant,
    TenantKey,
    TenantMember,
    TenantMemberRole,
    type TenantOverview,
    type TenantSetup,
    type UserCompany,
} from "common";

import { TtlCache } from "../helpers/ttl-cache";
import { Errors } from "../utils/errors";
import { focusReadiness } from "./focus-readiness";
import { SessionService } from "./session-service";

export const TENANT_HEADER = "x-tenant-id";

//-- The company setup (Company page checklist). Every item must be done before an agent is set up: the agent takes
//-- the memory and embedding settings of that moment and needs a model provider. A computer isn't part of it: an agent
//-- is hired without one (NO_COMPUTER) and waits for one, its messages queuing in its inbox.
const setupFrom = (memory: MemorySetting | undefined, providers: number): TenantSetup => ({
    //-- the domain's MX was checked at onboarding
    email: true,
    aiProviders: providers > 0,
    //-- the default storage is set, and not disconnected by deleting its AWS stack
    memory: !!memory?.provider && !memory.disconnectedAt,
});

export const isSetupDone = (setup: TenantSetup) => setup.email && setup.aiProviders && setup.memory;

const DEFAULT_CAP_CENTS = 30000;

//-- what a restricted company may still write: its bills and mana
const BILLING_WRITES = /^\/billing\//;

@Register()
export class TenantService extends AbstractService {
    constructor(
        protected readonly db: AbstractDbAdapter,
        private readonly sessionService: SessionService,
    ) {
        super(db);
    }

    //-- memberships only change when a company is created (nothing removes members yet)
    private readonly memberships = new TtlCache<TenantMember | null>(30_000);

    //-- The company a console request acts on: the x-tenant-id header, checked against the caller's memberships.
    async requireMember(req: HttpRequest) {
        const user = this.sessionService.getUserFromRequest(req);
        const header = req.headers[TENANT_HEADER];
        const tenantId = Array.isArray(header) ? header[0] : header;

        if (!tenantId) {
            throw Errors.TENANT_REQUIRED();
        }

        //-- one round trip: the membership (cached briefly) and the company (always fresh) in parallel
        const [member, tenant] = await Promise.all([
            this.memberships.get(`${tenantId}:${user.id}`, async () =>
                (await this.db.use(TenantMember).getOne({ _eq: { tenantId, userId: user.id } })) ?? null,
            ),
            this.db.use(Tenant).getById(tenantId),
        ]);

        if (!member || !tenant || tenant.suspended) {
            throw Errors.ACCESS_DENIED();
        }
        //-- a bill unpaid past its due date: everything can be read, only billing can be written (paying lifts it)
        if (tenant.restrictedAt && req.method !== HttpMethod.GET && !BILLING_WRITES.test(req.pathName)) {
            throw Errors.BILL_OVERDUE("A bill is overdue: the company is read-only until it's paid");
        }

        return { user, tenant, member };
    }

    async listCompanies(userId: string): Promise<UserCompany[]> {
        const memberships = await this.db.use(TenantMember).getRecords({ _eq: { userId } });

        if (!memberships.length) {
            return [];
        }

        const tenantIds = memberships.map((membership) => membership.tenantId);
        const [tenants, agents] = await Promise.all([
            this.db.use(Tenant).getByIds(tenantIds),
            this.db.use(Agent).getRecords({ _in: { tenantId: tenantIds } }, { projection: ["tenantId", "status"] }),
        ]);

        return tenants
            .filter((tenant) => !tenant.suspended)
            .map((tenant) => ({
                id: tenant.id,
                name: tenant.name,
                role: memberships.find((membership) => membership.tenantId === tenant.id)!.role,
                agentCount: agents.filter((agent) => agent.tenantId === tenant.id && agent.status !== AgentStatus.DELETED).length,
            }));
    }

    async createTenant(input: { name: string; ownerId: string }, tx: ITransaction) {
        const tenant = await this.db.use(Tenant, tx).createOne({
            name: input.name,
            ownerId: input.ownerId,
            termsAcceptedAt: Date.now(),
            capCents: DEFAULT_CAP_CENTS,
            agentBudgetCents: DEFAULT_AGENT_BUDGET_CENTS,
            warnAtPct: 80,
        });

        await this.db.use(TenantMember, tx).createOne({ tenantId: tenant.id, userId: input.ownerId, role: TenantMemberRole.OWNER });

        return tenant;
    }

    async setupOf(tenant: Tenant, tx?: ITransaction): Promise<TenantSetup> {
        const [providers, memory] = await Promise.all([
            this.db.use(AiProvider, tx).count({ _eq: { tenantId: tenant.id, status: AiProviderStatus.VALID } }),
            this.memoryOf(tenant, tx),
        ]);
        return setupFrom(memory, providers);
    }

    private async memoryOf(tenant: Tenant, tx?: ITransaction) {
        return tenant.memorySettingId ? await this.db.use(MemorySetting, tx).getById(tenant.memorySettingId) : undefined;
    }

    async getOverview(tenant: Tenant, ownerEmail: string, userId: string): Promise<TenantOverview> {
        const tenantId = tenant.id;
        //-- read fresh, not from the membership cache: it moves each time the member opens Need attention
        const member = await this.db.use(TenantMember).getOne({ _eq: { tenantId, userId } }, { projection: ["attentionSeenAt"] });
        const [agents, computers, projects, attention, attentionUnread, providers, memory, key, platform, connectorsNeedSignIn] = await Promise.all([
            this.db.use(Agent).getRecords({ _eq: { tenantId } }, { projection: ["id", "role", "status", "computerId", "spendCents"] }),
            //-- registered computers only (not invitations, not removed ones)
            this.db.use(Computer).getRecords({ _and: [{ _eq: { tenantId } }, { _in: { status: [ComputerStatus.ONLINE, ComputerStatus.OFFLINE] } }] }, { projection: ["kind"] }),
            this.db.use(Project).getRecords({ _eq: { tenantId } }, { projection: ["status", "pmId", "engineerIds"] }),
            this.db.use(Attention).getRecords({ _eq: { tenantId, state: AttentionState.OPEN } }, { projection: ["projectId"] }),
            this.db.use(Attention).count({ _and: [{ _eq: { tenantId, state: AttentionState.OPEN } }, { _gt: { createdAt: member?.attentionSeenAt ?? 0 } }] }),
            this.db.use(AiProvider).count({ _eq: { tenantId, status: AiProviderStatus.VALID } }),
            this.memoryOf(tenant),
            this.db.use(TenantKey).getOne({ _eq: { tenantId } }, { projection: ["fingerprint"] }),
            this.db.use(AiProvider).getOne({ _eq: { tenantId, type: AiProviderType.PLATFORM } }, { projection: ["id"] }),
            //-- the side menu's badge on Connectors: sign-ins lost (removed connectors left out)
            this.db.use(Connector).count({ _and: [{ _eq: { tenantId, signInState: SignInState.NEEDS_SIGN_IN } }, { _in: { status: [ConnectorStatus.ACTIVE, ConnectorStatus.PAUSED] } }] }),
        ]);

        const team = agents.filter((agent) => agent.status !== AgentStatus.DELETED);
        const setup = setupFrom(memory, providers);
        const byProject = new Map<string, number>();
        for (const item of attention) {
            if (item.projectId) byProject.set(item.projectId, (byProject.get(item.projectId) || 0) + 1);
        }

        return {
            id: tenant.id,
            ...(key ? { keyFingerprint: key.fingerprint } : {}),
            name: tenant.name,
            ownerEmail,
            createdAt: tenant.createdAt,
            agents: team.length,
            agentsReady: team.filter((agent) => !!agent.computerId).length,
            working: team.filter((agent) => agent.status === AgentStatus.WORKING || agent.status === AgentStatus.REVIEWING).length,
            sleeping: team.filter((agent) => agent.status === AgentStatus.SLEEPING).length,
            noComputer: team.filter((agent) => agent.status === AgentStatus.NO_COMPUTER).length,
            computers: computers.length,
            computerKinds: new Set(computers.map((computer) => computer.kind)).size,
            projects: projects.length,
            attention: attention.length,
            attentionUnread,
            spendCents: team.reduce((sum, agent) => sum + (agent.spendCents || 0), 0),
            capCents: tenant.capCents ?? DEFAULT_CAP_CENTS,
            ...(platform && { manaLeft: (tenant.manaBought || 0) - (tenant.manaUsed || 0), manaBought: tenant.manaBought || 0 }),
            setup,
            focus: focusReadiness(agents, projects, setup),
            attentionByProject: [...byProject].map(([projectId, count]) => ({ projectId, count })),
            connectorsNeedSignIn,
        };
    }
}
