import { AbstractLogger, AbstractModel, Column, Index, Model, Register } from "@clairejs/core";
import { AbstractDbAdapter, type ITransaction } from "@clairejs/orm";
import { AbstractService } from "@clairejs/server";
import { decryptSecret, encryptSecret } from "tamidi-payment-sdk/backend";

import { Agent, AgentStatus, AiProvider, AiProviderType, isAgentInactive, MANA_PER_USD, Tenant } from "common";

import { config } from "../config/config";
import { Errors } from "../utils/errors";
import { LitellmClient, LitellmError } from "./litellm-client";
import { PlatformCatalogService } from "./platform-catalog-service";

//-- An agent's key on the platform LiteLLM (docs/platform-tokens-billing-plan.md §2). The key is the platform's, not
//-- the company's: it is kept encrypted with SECRET_ENCRYPTION_KEY and handed to the agent over its own session.
//-- Backend-only.
@Model()
@Index([["agentId", 1]], { unique: true })
export class PlatformAgentKey extends AbstractModel {
    @Column({ isRequired: true })
    tenantId!: string;

    @Column({ isRequired: true, description: "Also the key's alias on LiteLLM" })
    agentId!: string;

    @Column({ isRequired: true, description: "LiteLLM's hash of the key (what /key/block takes)", textLength: 128 })
    tokenHash!: string;

    @Column({ isRequired: true, description: "The key, encrypted with SECRET_ENCRYPTION_KEY", textLength: 1024 })
    keyCipher!: string;

    @Column({ description: "Blocked on LiteLLM (the agent is deactivated)" })
    blocked?: boolean;
}

const usd = (mana: number) => Math.max(0, mana) / MANA_PER_USD;

@Register()
export class PlatformTokenService extends AbstractService {
    constructor(
        protected readonly db: AbstractDbAdapter,
        private readonly litellm: LitellmClient,
        private readonly logger: AbstractLogger,
        private readonly catalog: PlatformCatalogService,
    ) {
        super(db);
    }

    get configured() {
        return this.litellm.configured && !!this.encryptionKey();
    }

    get baseUrl() {
        return this.litellm.baseUrl;
    }

    //-- the company's team, created once (kept when the provider is removed, so its mana and spend stay)
    async ensureTeam(tenant: Tenant, chatModels: string[], tx?: ITransaction) {
        if (!this.configured) {
            throw Errors.LITELLM_NOT_CONFIGURED("Platform tokens aren't available on this server yet");
        }
        const models = await this.catalog.teamModels(chatModels);
        const existing = await this.litellm.teamInfo(tenant.id);
        if (existing) {
            await this.litellm.updateTeam(tenant.id, { maxBudgetUsd: usd(tenant.manaBought || 0), models });
        } else {
            await this.litellm.createTeam({ tenantId: tenant.id, name: tenant.name, maxBudgetUsd: usd(tenant.manaBought || 0), models });
        }
        if (!tenant.litellmTeamAt) {
            await this.db.use(Tenant, tx).updateById(tenant.id, { litellmTeamAt: Date.now() });
        }
    }

    //-- the team's allowed models follow the provider's (and every catalog embedding model)
    async setModels(tenantId: string, chatModels: string[]) {
        await this.litellm.updateTeam(tenantId, { models: await this.catalog.teamModels(chatModels) });
    }

    //-- the agent's key, made on first use. Undefined when the company has no Platform tokens or the agent may not
    //-- call models (deleted).
    async keyFor(agent: Pick<Agent, "id" | "tenantId" | "status">): Promise<string | undefined> {
        if (agent.status === AgentStatus.DELETED || !this.configured) {
            return undefined;
        }
        const provider = await this.db.use(AiProvider).getOne({ _eq: { tenantId: agent.tenantId, type: AiProviderType.PLATFORM } }, { projection: ["id"] });
        if (!provider) {
            return undefined;
        }

        const record = await this.db.use(PlatformAgentKey).getOne({ _eq: { agentId: agent.id } });
        if (record) {
            return decryptSecret(record.keyCipher, this.requireEncryptionKey());
        }

        //-- a key LiteLLM still has under this alias (a record lost, or a half-done earlier try) is replaced
        await this.litellm.deleteKeys([agent.id]);
        const created = await this.litellm.generateKey({ tenantId: agent.tenantId, agentId: agent.id });
        try {
            await this.db.use(PlatformAgentKey).createOne({
                tenantId: agent.tenantId,
                agentId: agent.id,
                tokenHash: created.token,
                keyCipher: encryptSecret(created.key, this.requireEncryptionKey()),
                ...(isAgentInactive(agent.status) && { blocked: true }),
            });
        } catch (err: unknown) {
            //-- another request made one at the same time: keep that one
            if ((err as { name?: unknown })?.name !== "QUERY_UNIQUE_CONSTRAINT") {
                throw err;
            }
            const winner = await this.db.use(PlatformAgentKey).getOne({ _eq: { agentId: agent.id } });
            if (winner) {
                return decryptSecret(winner.keyCipher, this.requireEncryptionKey());
            }
            throw err;
        }
        if (isAgentInactive(agent.status)) {
            await this.litellm.blockKey(created.token, true);
        }
        return created.key;
    }

    //-- deactivated agents can't spend; reactivated ones can again. Best effort: the reconcile job repairs a miss.
    async setAgentBlocked(agentId: string, blocked: boolean) {
        const record = await this.db.use(PlatformAgentKey).getOne({ _eq: { agentId } });
        if (!record || !!record.blocked === blocked) {
            return;
        }
        await this.bestEffort(`${blocked ? "block" : "unblock"} key of agent ${agentId}`, async () => {
            await this.litellm.blockKey(record.tokenHash, blocked);
            await this.db.use(PlatformAgentKey).updateById(record.id, { blocked });
        });
    }

    //-- the agent is deleted: its key goes
    async revokeAgent(agentId: string) {
        if (!this.configured) return;
        await this.bestEffort(`delete key of agent ${agentId}`, async () => {
            await this.litellm.deleteKeys([agentId]);
            await this.db.use(PlatformAgentKey).deleteMany({ _eq: { agentId } });
        });
    }

    //-- the company removed Platform tokens: its agents' keys go, the team (and its mana) stays
    async revokeCompany(tenantId: string) {
        if (!this.configured) return;
        const records = await this.db.use(PlatformAgentKey).getRecords({ _eq: { tenantId } }, { projection: ["agentId"] });
        await this.bestEffort(`delete keys of company ${tenantId}`, async () => {
            await this.litellm.deleteKeys(records.map((record) => record.agentId));
            await this.db.use(PlatformAgentKey).deleteMany({ _eq: { tenantId } });
        });
    }

    //-- an overdue bill: the company's team can't spend until it's paid (the reconcile job repairs a miss)
    async setCompanyBlocked(tenantId: string, blocked: boolean) {
        if (!this.configured) return;
        const provider = await this.db.use(AiProvider).getOne({ _eq: { tenantId, type: AiProviderType.PLATFORM } }, { projection: ["id"] });
        if (!provider) return;
        await this.bestEffort(`${blocked ? "block" : "unblock"} team of company ${tenantId}`, () => this.litellm.blockTeam(tenantId, blocked));
    }

    //-- the team's budget is all mana bought (absolute, so a retry can't add twice)
    async syncBudget(tenant: Pick<Tenant, "id" | "manaBought">) {
        await this.litellm.updateTeam(tenant.id, { maxBudgetUsd: usd(tenant.manaBought || 0) });
    }

    //-- mana used, from the team's spend
    async refreshUsed(tenantId: string) {
        const team = await this.litellm.teamInfo(tenantId);
        if (!team) return undefined;
        const manaUsed = Math.round((team.spend || 0) * MANA_PER_USD);
        await this.db.use(Tenant).updateById(tenantId, { manaUsed, manaUsedAt: Date.now() });
        return manaUsed;
    }

    //-- Hourly: LiteLLM is set to match the platform's records. Missing team → created; budget and models set again;
    //-- keys of deleted agents deleted; blocked state follows the agent's status.
    async reconcile() {
        if (!this.configured) return;
        const providers = await this.db.use(AiProvider).getRecords({ _eq: { type: AiProviderType.PLATFORM } }, { projection: ["tenantId", "models"] });
        for (const provider of providers) {
            await this.bestEffort(`reconcile company ${provider.tenantId}`, async () => {
                const tenant = await this.db.use(Tenant).getById(provider.tenantId);
                if (!tenant) return;
                await this.ensureTeam(tenant, provider.models || []);

                const [records, agents] = await Promise.all([
                    this.db.use(PlatformAgentKey).getRecords({ _eq: { tenantId: tenant.id } }),
                    this.db.use(Agent).getRecords({ _eq: { tenantId: tenant.id } }, { projection: ["id", "status"] }),
                ]);
                const statusOf = new Map(agents.map((agent) => [agent.id, agent.status]));
                for (const record of records) {
                    const status = statusOf.get(record.agentId);
                    if (!status || status === AgentStatus.DELETED) {
                        await this.revokeAgent(record.agentId);
                    } else {
                        const blocked = isAgentInactive(status);
                        if (!!record.blocked !== blocked) {
                            await this.litellm.blockKey(record.tokenHash, blocked);
                            await this.db.use(PlatformAgentKey).updateById(record.id, { blocked });
                        }
                    }
                }

                //-- a record whose key LiteLLM lost: dropped, so the agent gets a new key on its next fetch
                const onLitellm = new Set((await this.litellm.teamKeys(tenant.id)).map((key) => key.key_alias).filter((alias): alias is string => !!alias));
                for (const record of records) {
                    if (!onLitellm.has(record.agentId)) {
                        await this.db.use(PlatformAgentKey).deleteById(record.id);
                    }
                }

                //-- blocked exactly while the company is restricted for an unpaid bill
                const team = await this.litellm.teamInfo(tenant.id);
                if (team && !!team.blocked !== !!tenant.restrictedAt) {
                    await this.litellm.blockTeam(tenant.id, !!tenant.restrictedAt);
                }

                await this.refreshUsed(tenant.id);
            });
        }
    }

    private async bestEffort(what: string, run: () => Promise<void>) {
        try {
            await run();
        } catch (err: unknown) {
            if (!(err instanceof LitellmError)) {
                throw err;
            }
            this.logger.warn("Platform tokens: LiteLLM call failed; the reconcile job will repair it", { what, message: err.message });
        }
    }

    //-- SECRET_ENCRYPTION_KEY: 32 bytes, base64
    private encryptionKey() {
        const key = config.SECRET_ENCRYPTION_KEY?.trim();
        return key && Buffer.from(key, "base64").length === 32 ? key : undefined;
    }

    private requireEncryptionKey() {
        const key = this.encryptionKey();
        if (!key) {
            throw Errors.LITELLM_NOT_CONFIGURED("Secret encryption isn't configured on this server");
        }
        return key;
    }
}
