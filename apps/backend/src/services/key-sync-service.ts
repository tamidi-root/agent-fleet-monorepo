import { Register } from "@clairejs/core";
import { AbstractDbAdapter, type ITransaction } from "@clairejs/orm";
import { AbstractService } from "@clairejs/server";

import {
    Agent,
    AiProvider,
    AgentKeyStatus,
    type Envelope,
    KeySyncKind,
    type KeySyncItem,
    type KeySyncResponse,
    type KeySyncUpdate,
    KnowledgeItem,
    Project,
    ProjectChannel,
    TenantKey,
} from "common";

import { Errors } from "../utils/errors";
import { AgentKeyService } from "./agent-key-service";

//-- Who should be able to read what (design/encryption-plan.md §3): a project's goal, knowledge items and channels by
//-- the agents on the project; AI keys by every agent of the company; everything by the tenant key. The platform works
//-- out which envelopes miss a reader; the owner's browser adds the wraps (it alone can open the data keys) and only
//-- for agent keys the tenant key endorsed. New writes are sealed to the tenant key and widened here the same way.
@Register()
export class KeySyncService extends AbstractService {
    constructor(
        protected readonly db: AbstractDbAdapter,
        private readonly agentKeyService: AgentKeyService,
    ) {
        super(db);
    }

    async pending(tenantId: string, tx?: ITransaction): Promise<KeySyncResponse> {
        const keys = await this.agentKeyService.list(tenantId, [AgentKeyStatus.ACTIVE], tx);
        if (!keys.length) return { items: [], keys: [] };

        const keyIdsOf = (agentIds: (string | undefined)[]) => keys.filter((key) => agentIds.includes(key.agentId)).map((key) => key.keyId);
        const allKeyIds = keys.map((key) => key.keyId);
        const items: KeySyncItem[] = [];
        const add = (item: Omit<KeySyncItem, "missing">, readers: string[]) => {
            const missing = readers.filter((keyId) => !item.envelope.wraps.some((wrap) => wrap.to === keyId));
            if (missing.length) items.push({ ...item, missing });
        };

        const [projects, knowledge, channels, providers, agents] = await Promise.all([
            this.db.use(Project, tx).getRecords({ _eq: { tenantId } }, { projection: ["id", "pmId", "engineerIds", "goal"] }),
            this.db.use(KnowledgeItem, tx).getRecords({ _eq: { tenantId } }),
            this.db.use(ProjectChannel, tx).getRecords({ _eq: { tenantId } }),
            this.db.use(AiProvider, tx).getRecords({ _eq: { tenantId } }),
            this.db.use(Agent, tx).getByIds([...new Set(keys.map((key) => key.agentId))], { projection: ["id", "tenantId", "email", "emailSecret"] }),
        ]);

        for (const project of projects) {
            const readers = keyIdsOf([project.pmId, ...(project.engineerIds || [])]);
            if (!readers.length) continue;
            if (project.goal) add({ kind: KeySyncKind.PROJECT_GOAL, id: project.id, projectId: project.id, envelope: project.goal }, readers);
            for (const item of knowledge.filter((record) => record.projectId === project.id)) {
                add({ kind: KeySyncKind.KNOWLEDGE, id: item.id, projectId: project.id, knowledgeKind: item.kind, envelope: item.content }, readers);
            }
            for (const channel of channels.filter((record) => record.projectId === project.id)) {
                add({ kind: KeySyncKind.CHANNEL, id: channel.id, projectId: project.id, channelType: channel.channelType, envelope: channel.channelConfiguration }, readers);
            }
        }
        for (const provider of providers) {
            if (provider.secret) add({ kind: KeySyncKind.AI_PROVIDER, id: provider.id, providerType: provider.type, envelope: provider.secret }, allKeyIds);
        }
        //-- an agent's own secrets: for that agent only
        for (const agent of agents) {
            if (agent.emailSecret && agent.email && agent.tenantId === tenantId) {
                add({ kind: KeySyncKind.AGENT_MAILBOX, id: agent.id, agentEmail: agent.email, envelope: agent.emailSecret }, keyIdsOf([agent.id]));
            }
        }

        const referenced = new Set(items.flatMap((item) => item.missing));
        return { items, keys: keys.filter((key) => referenced.has(key.keyId)) };
    }

    //-- Takes back the same envelopes with more wraps: nothing else may change, and each new wrap must be for the tenant
    //-- key or an endorsed agent key in use.
    async apply(tenantId: string, updates: KeySyncUpdate[], tx?: ITransaction) {
        const tenantKey = await this.db.use(TenantKey, tx).getOne({ _eq: { tenantId } }, { projection: ["fingerprint"] });
        const readers = new Set([tenantKey?.fingerprint, ...(await this.agentKeyService.list(tenantId, [AgentKeyStatus.ACTIVE], tx)).map((key) => key.keyId)]);
        let updated = 0;

        for (const update of updates) {
            const stored = await this.stored(tenantId, update, tx);
            if (!onlyMoreWraps(stored, update.envelope, readers)) {
                throw Errors.BAD_USER_INPUT("Key sync may only add readers");
            }
            if (update.envelope.wraps.length === stored.wraps.length) continue;

            switch (update.kind) {
                case KeySyncKind.PROJECT_GOAL:
                    await this.db.use(Project, tx).updateById(update.id, { goal: update.envelope });
                    break;
                case KeySyncKind.KNOWLEDGE:
                    await this.db.use(KnowledgeItem, tx).updateById(update.id, { content: update.envelope });
                    break;
                case KeySyncKind.CHANNEL:
                    await this.db.use(ProjectChannel, tx).updateById(update.id, { channelConfiguration: update.envelope });
                    break;
                case KeySyncKind.AI_PROVIDER:
                    await this.db.use(AiProvider, tx).updateById(update.id, { secret: update.envelope });
                    break;
                case KeySyncKind.AGENT_MAILBOX:
                    await this.db.use(Agent, tx).updateById(update.id, { emailSecret: update.envelope });
                    break;
            }
            updated++;
        }
        return updated;
    }

    private async stored(tenantId: string, update: KeySyncUpdate, tx?: ITransaction): Promise<Envelope> {
        const notFound = () => Errors.NOT_FOUND("Nothing to update");
        const record = await (async () => {
            switch (update.kind) {
                case KeySyncKind.PROJECT_GOAL: {
                    const project = await this.db.use(Project, tx).getById(update.id).catch(() => undefined);
                    return project && { tenantId: project.tenantId, envelope: project.goal };
                }
                case KeySyncKind.KNOWLEDGE: {
                    const item = await this.db.use(KnowledgeItem, tx).getById(update.id).catch(() => undefined);
                    return item && { tenantId: item.tenantId, envelope: item.content };
                }
                case KeySyncKind.CHANNEL: {
                    const channel = await this.db.use(ProjectChannel, tx).getById(update.id).catch(() => undefined);
                    return channel && { tenantId: channel.tenantId, envelope: channel.channelConfiguration };
                }
                case KeySyncKind.AI_PROVIDER: {
                    const provider = await this.db.use(AiProvider, tx).getById(update.id).catch(() => undefined);
                    return provider && { tenantId: provider.tenantId, envelope: provider.secret };
                }
                case KeySyncKind.AGENT_MAILBOX: {
                    const agent = await this.db.use(Agent, tx).getById(update.id).catch(() => undefined);
                    return agent && { tenantId: agent.tenantId, envelope: agent.emailSecret };
                }
            }
        })();
        if (!record?.envelope || record.tenantId !== tenantId) throw notFound();
        return record.envelope;
    }
}

const sameWrap = (left: Envelope["wraps"][number], right: Envelope["wraps"][number]) => left.to === right.to && left.enc === right.enc && left.key === right.key;

export const onlyMoreWraps = (stored: Envelope, next: Envelope, readers: Set<string | undefined>) =>
    next.v === stored.v &&
    next.nonce === stored.nonce &&
    next.body === stored.body &&
    next.by === stored.by &&
    next.sig === stored.sig &&
    stored.wraps.every((wrap) => next.wraps.some((candidate) => sameWrap(wrap, candidate))) &&
    new Set(next.wraps.map((wrap) => wrap.to)).size === next.wraps.length &&
    next.wraps.every((wrap) => stored.wraps.some((old) => sameWrap(old, wrap)) || readers.has(wrap.to));
