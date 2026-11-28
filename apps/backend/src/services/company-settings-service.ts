import { Register } from "@clairejs/core";
import { AbstractDbAdapter, type ITransaction } from "@clairejs/orm";
import { AbstractService } from "@clairejs/server";
import { createHash, randomBytes } from "crypto";

import {
    Agent,
    AgentStatus,
    AiProvider,
    AiProviderType,
    Computer,
    DEFAULT_AGENT_BUDGET_CENTS,
    type SettingsAi,
    type SettingsComputer,
    type SettingsEmail,
    type SettingsMemory,
    MemoryProvider,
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
};

//-- keys of each provider start like this; catches a key pasted into the wrong provider
export const KEY_PREFIX: Partial<Record<AiProviderType, string>> = {
    [AiProviderType.ANTHROPIC]: "sk-ant-",
    [AiProviderType.OPENAI]: "sk-",
    [AiProviderType.GEMINI]: "AIza",
};

export const maskKey = (key: string) => `${key.match(/^(sk-ant-|sk-|AIza)/)?.[0] ?? ""}…${key.slice(-4)}`;

const isMemoryProvider = (value?: string): value is MemoryProvider => Object.values<string>(MemoryProvider).includes(value || "");

const hashToken = (token: string) => createHash("sha256").update(token).digest("hex");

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
                { _and: [{ _eq: { tenantId: tenant.id } }, { _neq: { status: AgentStatus.RETIRED } }] },
                { projection: ["id", "email", "name", "role", "hasEmailPassword"], order: [{ createdAt: "asc" }] },
            ),
        ]);

        return {
            domain: tenant.emailDomain,
            mxOk: dnsInfo.valid && dnsInfo.mx.length > 0,
            mailboxes: agents.map((agent) => ({
                agentId: agent.id,
                email: agent.email,
                name: agent.name,
                role: agent.role,
                hasPassword: !!agent.hasEmailPassword,
            })),
        };
    }

    async listComputers(tenantId: string): Promise<SettingsComputer[]> {
        const [computers, agents] = await Promise.all([
            this.db.use(Computer).getRecords({ _eq: { tenantId } }, { order: [{ createdAt: "asc" }] }),
            this.db.use(Agent).getRecords(
                { _and: [{ _eq: { tenantId } }, { _neq: { status: AgentStatus.RETIRED } }] },
                { projection: ["name", "computerId"], order: [{ createdAt: "asc" }] },
            ),
        ]);

        return computers.map((computer) => ({
            id: computer.id,
            name: computer.name,
            os: computer.os,
            arch: computer.arch,
            cores: computer.cores,
            agents: agents.filter((agent) => agent.computerId === computer.id).map((agent) => agent.name),
            cpuPct: computer.cpuPct,
            ramPct: computer.ramPct,
            diskUsedGb: computer.diskUsedGb,
            diskTotalGb: computer.diskTotalGb,
            status: computer.status,
            lastSeenAt: computer.lastSeenAt,
        }));
    }

    //-- a new registration token; only its hash and last 4 are kept, the caller shows it once
    async rotateToken(tenantId: string, tx?: ITransaction) {
        const token = `flreg_${randomBytes(16).toString("hex")}`;
        const tokenLast4 = token.slice(-4);
        await this.db.use(Tenant, tx).updateById(tenantId, { registrationTokenHash: hashToken(token), registrationTokenLast4: tokenLast4 });
        return { token, tokenLast4 };
    }

    async getAi(tenant: Tenant, tx?: ITransaction): Promise<SettingsAi> {
        const [providers, agents] = await Promise.all([
            this.db.use(AiProvider, tx).getRecords({ _eq: { tenantId: tenant.id } }, { order: [{ createdAt: "asc" }] }),
            this.db.use(Agent).getRecords(
                { _and: [{ _eq: { tenantId: tenant.id } }, { _neq: { status: AgentStatus.RETIRED } }] },
                { projection: ["spendCents"] },
            ),
        ]);

        return {
            providers: providers.map((provider) => ({
                type: provider.type,
                status: provider.status,
                keyMask: provider.keyMask,
                baseUrl: provider.baseUrl,
                models: provider.models || [],
                createdAt: provider.createdAt,
            })),
            capCents: tenant.capCents ?? DEFAULT_CAP_CENTS,
            agentBudgetCents: tenant.agentBudgetCents ?? DEFAULT_AGENT_BUDGET_CENTS,
            warnAtPct: tenant.warnAtPct ?? DEFAULT_WARN_AT_PCT,
            spentCents: agents.reduce((sum, agent) => sum + (agent.spendCents || 0), 0),
        };
    }

    getMemory(tenant: Tenant): SettingsMemory {
        return {
            provider: isMemoryProvider(tenant.memoryProvider) ? tenant.memoryProvider : undefined,
            bucket: tenant.memoryBucket,
            location: tenant.memoryLocation,
            principal: tenant.memoryPrincipal,
            extra: tenant.memoryExtra,
        };
    }
}
