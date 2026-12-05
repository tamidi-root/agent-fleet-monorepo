import { Register } from "@clairejs/core";
import { AbstractDbAdapter, type ITransaction } from "@clairejs/orm";
import { AbstractService } from "@clairejs/server";

import {
    Agent,
    AgentStatus,
    AiProvider,
    AiProviderType,
    DEFAULT_AGENT_BUDGET_CENTS,
    PLATFORM_LAUNCH_MODELS,
    type SettingsAi,
    type SettingsEmail,
    Tenant,
} from "common";

import { DnsService } from "./dns-service";

//-- same default as a new company (tenant-service)
const DEFAULT_CAP_CENTS = 30000;
const DEFAULT_WARN_AT_PCT = 80;

export const DEFAULT_MODELS: Record<AiProviderType, string[]> = {
    [AiProviderType.ANTHROPIC]: ["claude-opus-5-5", "claude-sonnet-5-5", "claude-haiku-5-5"],
    [AiProviderType.OPENAI]: [],
    [AiProviderType.GEMINI]: [],
    [AiProviderType.LITELLM]: [],
    [AiProviderType.PLATFORM]: PLATFORM_LAUNCH_MODELS,
};

//-- Order of use: by priority; providers from before priorities existed come after, oldest first.
export const byPriority = <T extends Pick<AiProvider, "priority" | "createdAt">>(providers: T[]) =>
    [...providers].sort((a, b) => (a.priority ?? Number.MAX_SAFE_INTEGER) - (b.priority ?? Number.MAX_SAFE_INTEGER) || a.createdAt - b.createdAt);

//-- Tenant fields that can be cleared: the ORM clears a field when it is written as null.
export type TenantUpdate = { [K in keyof Tenant]?: Tenant[K] | null };

@Register()
export class CompanySettingsService extends AbstractService {
    constructor(
        protected readonly db: AbstractDbAdapter,
        private readonly dnsService: DnsService,
    ) {
        super(db);
    }

    async getEmail(tenant: Tenant): Promise<SettingsEmail> {
        const [dnsInfo, agents] = await Promise.all([
            this.dnsService.check(tenant.emailDomain),
            this.db.use(Agent).getRecords(
                { _and: [{ _eq: { tenantId: tenant.id } }, { _neq: { status: AgentStatus.DELETED } }] },
                { projection: ["id", "email", "name", "role", "hasEmailPassword"], order: [{ createdAt: "asc" }] },
            ),
        ]);

        return {
            domain: tenant.emailDomain,
            mxOk: dnsInfo.valid && dnsInfo.mx.length > 0,
            mailboxes: agents.map((agent) => ({
                agentId: agent.id,
                email: agent.email || "",
                name: agent.name,
                role: agent.role,
                hasPassword: !!agent.hasEmailPassword,
            })),
        };
    }

    async getAi(tenant: Tenant, tx?: ITransaction): Promise<SettingsAi> {
        const [providers, agents] = await Promise.all([
            this.db.use(AiProvider, tx).getRecords({ _eq: { tenantId: tenant.id } }),
            this.db.use(Agent).getRecords(
                { _and: [{ _eq: { tenantId: tenant.id } }, { _neq: { status: AgentStatus.DELETED } }] },
                { projection: ["spendCents"] },
            ),
        ]);

        const manaBought = tenant.manaBought || 0;
        return {
            providers: byPriority(providers).map((provider, index) => ({
                type: provider.type,
                status: provider.status,
                keyMask: provider.keyMask,
                baseUrl: provider.baseUrl,
                models: provider.models || [],
                priority: index,
                ...(provider.type === AiProviderType.PLATFORM && { manaBought, manaLeft: manaBought - (tenant.manaUsed || 0) }),
                createdAt: provider.createdAt,
            })),
            capCents: tenant.capCents ?? DEFAULT_CAP_CENTS,
            agentBudgetCents: tenant.agentBudgetCents ?? DEFAULT_AGENT_BUDGET_CENTS,
            warnAtPct: tenant.warnAtPct ?? DEFAULT_WARN_AT_PCT,
            spentCents: agents.reduce((sum, agent) => sum + (agent.spendCents || 0), 0),
        };
    }
}
