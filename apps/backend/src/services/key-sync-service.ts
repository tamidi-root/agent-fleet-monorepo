import { Register } from "@clairejs/core";
import { AbstractDbAdapter, type ITransaction } from "@clairejs/orm";
import { AbstractService } from "@clairejs/server";

import {
    Agent,
    AgentChannel,
    AgentConnection,
    AgentGitKey,
    AgentStatus,
    AiProvider,
    AgentKeyStatus,
    channelProviderOf,
    type Envelope,
    KeySyncKind,
    type KeySyncItem,
    type KeySyncResponse,
    type KeySyncUpdate,
    Connector,
    ConnectorAccess,
    ConnectorStatus,
    KnowledgeItem,
    MemoryLayer,
    Project,
    ProjectConnector,
    Skill,
    SkillVersion,
    TenantKey,
} from "common";

import { Errors } from "../utils/errors";
import { AgentKeyService } from "./agent-key-service";
import { accessOf, ConnectorService } from "./connector-service";
import { readsProject } from "./project-service";

//-- Who should be able to read what (design/encryption-plan.md §3): a project's goal and knowledge items by the agents
//-- on the project; a connector's details (and shared credential) by the agents allowed to use it, a project's
//-- settings for a connector by the project's agents allowed to use it; AI keys by every agent of the company;
//-- everything by the tenant key. The platform works
//-- out which envelopes miss a reader; the owner's browser adds the wraps (it alone can open the data keys) and only
//-- for agent keys the tenant key endorsed. New writes are sealed to the tenant key and widened here the same way.
@Register()
export class KeySyncService extends AbstractService {
    constructor(
        protected readonly db: AbstractDbAdapter,
        private readonly agentKeyService: AgentKeyService,
        private readonly connectors: ConnectorService,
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

        const [projects, knowledge, connectors, assignments, providers, everyone, channels, layers, identities, gitKeys] = await Promise.all([
            this.db.use(Project, tx).getRecords({ _eq: { tenantId } }, { projection: ["id", "pmId", "engineerIds", "goal", "environments"] }),
            this.db.use(KnowledgeItem, tx).getRecords({ _eq: { tenantId } }),
            this.db.use(Connector, tx).getRecords({ _eq: { tenantId, status: ConnectorStatus.ACTIVE } }),
            this.db.use(ProjectConnector, tx).getRecords({ _eq: { tenantId } }),
            this.db.use(AiProvider, tx).getRecords({ _eq: { tenantId } }),
            this.db.use(Agent, tx).getRecords({ _eq: { tenantId } }, { projection: ["id", "name", "role", "status", "memorySyncedAt", "memoryKeyId"] }),
            this.db.use(AgentChannel, tx).getRecords({ _eq: { tenantId } }),
            this.db.use(MemoryLayer, tx).getRecords({ _eq: { tenantId } }),
            this.db.use(AgentConnection, tx).getRecords({ _eq: { tenantId } }),
            this.db.use(AgentGitKey, tx).getRecords({ _eq: { tenantId } }),
        ]);

        //-- a project: its members and the secretary; company knowledge: every agent
        for (const project of projects) {
            const readers = keyIdsOf(everyone.filter((agent) => agent.status !== AgentStatus.DELETED && readsProject(project, agent)).map((agent) => agent.id));
            if (!readers.length) continue;
            if (project.goal) add({ kind: KeySyncKind.PROJECT_GOAL, id: project.id, projectId: project.id, envelope: project.goal }, readers);
            for (const item of knowledge.filter((record) => record.projectId === project.id)) {
                add({ kind: KeySyncKind.KNOWLEDGE, id: item.id, projectId: project.id, knowledgeKind: item.kind, envelope: item.content }, readers);
            }
            for (const environment of project.environments || []) {
                add({ kind: KeySyncKind.PROJECT_ENVIRONMENT, id: project.id, projectId: project.id, environmentName: environment.name, envelope: environment.url }, readers);
            }
        }
        for (const item of knowledge.filter((record) => !record.projectId)) {
            add({ kind: KeySyncKind.KNOWLEDGE, id: item.id, knowledgeKind: item.kind, envelope: item.content }, allKeyIds);
        }
        //-- shared memory layers' keys (docs/shared-memory-plan.md): the company's for every agent, a project's for its readers
        for (const layer of layers) {
            if (!layer.key) continue;
            const project = layer.projectId ? projects.find((record) => record.id === layer.projectId) : undefined;
            if (layer.projectId && !project) continue;
            const readers = project ? keyIdsOf(everyone.filter((agent) => agent.status !== AgentStatus.DELETED && readsProject(project, agent)).map((agent) => agent.id)) : allKeyIds;
            add({ kind: KeySyncKind.MEMORY_LAYER, id: layer.id, ...(layer.projectId && { projectId: layer.projectId }), envelope: layer.key }, readers);
        }
        for (const connector of connectors) {
            const allowed = this.connectors.allowed(connector, assignments, projects, everyone);
            const readers = keyIdsOf(allowed.map((agent) => agent.id));
            if (readers.length && connector.details) add({ kind: KeySyncKind.CONNECTOR, id: connector.id, connectorRef: connector.ref, envelope: connector.details }, readers);
            if (readers.length && connector.secret) add({ kind: KeySyncKind.CONNECTOR_SECRET, id: connector.id, connectorRef: connector.ref, envelope: connector.secret }, readers);
            //-- a project's settings: its agents allowed to use the connector
            for (const item of assignments.filter((record) => record.connectorId === connector.id && record.settings)) {
                const project = projects.find((record) => record.id === item.projectId);
                if (!project || !item.settings) continue;
                const members = everyone.filter((agent) => readsProject(project, agent) && accessOf(connector, agent.role) !== ConnectorAccess.NONE);
                const projectReaders = keyIdsOf(members.map((agent) => agent.id));
                if (projectReaders.length) {
                    add({ kind: KeySyncKind.PROJECT_CONNECTOR, id: item.id, projectId: project.id, connectorRef: connector.ref, ...(item.legacyChannel && { legacyChannel: true, channelType: channelProviderOf(connector.kind) }), envelope: item.settings }, projectReaders);
                }
            }
        }
        for (const provider of providers) {
            if (provider.secret) add({ kind: KeySyncKind.AI_PROVIDER, id: provider.id, providerType: provider.type, envelope: provider.secret }, allKeyIds);
        }
        //-- an agent's own chat apps (credentials, and who may write to the bot): for that agent only
        for (const channel of channels) {
            add({ kind: KeySyncKind.AGENT_CHANNEL, id: channel.id, agentId: channel.agentId, agentChannelRef: channel.ref, envelope: channel.secret }, keyIdsOf([channel.agentId]));
            if (channel.access) {
                add({ kind: KeySyncKind.AGENT_CHANNEL_ACCESS, id: channel.id, agentId: channel.agentId, agentChannelRef: channel.ref, envelope: channel.access }, keyIdsOf([channel.agentId]));
            }
        }

        //-- a PM's own identity on a code host, and an agent's git key: for that agent only (a connector it may no longer
        //-- use gets no new reader)
        for (const connection of identities) {
            const connector = connectors.find((record) => record.id === connection.connectorId);
            if (!connection.identity || !connector) continue;
            add({ kind: KeySyncKind.AGENT_IDENTITY, id: connection.id, agentId: connection.agentId, connectorRef: connector.ref, envelope: connection.identity }, keyIdsOf([connection.agentId]));
        }
        for (const key of gitKeys) {
            if (key.toRemove) continue;
            add({ kind: KeySyncKind.GIT_KEY, id: key.id, agentId: key.agentId, gitKeyRef: key.ref, envelope: key.privateKey }, keyIdsOf([key.agentId]));
        }

        //-- memory written for an agent's earlier key (Give computer, design/encryption-plan.md §4): re-sealed in the browser
        const memory = everyone
            .filter((agent) => agent.memorySyncedAt && agent.status !== AgentStatus.DELETED)
            .flatMap((agent) => keys.filter((key) => key.agentId === agent.id && key.keyId !== agent.memoryKeyId).map((key) => ({ agentId: agent.id, keyId: key.keyId })));

        //-- a company skill's versions: for the agents that have that version
        const companySkills = await this.db.use(Skill, tx).getRecords({ _and: [{ _eq: { tenantId } }, { _neq: { removed: true } }] }, { projection: ["skillId"] });
        if (companySkills.length) {
            const pins = await this.db.use(Agent, tx).getRecords({ _and: [{ _eq: { tenantId } }, { _neq: { status: AgentStatus.DELETED } }] }, { projection: ["id", "skills"] });
            const versions = await this.db.use(SkillVersion, tx).getRecords({ _in: { skillId: companySkills.map((skill) => skill.skillId) } });
            for (const version of versions) {
                const holders = pins.filter((agent) => (agent.skills || []).includes(`${version.skillId}@${version.version}`)).map((agent) => agent.id);
                const readers = keyIdsOf(holders);
                if (version.content && readers.length) add({ kind: KeySyncKind.SKILL, id: version.id, skillId: version.skillId, skillVersion: version.version, envelope: version.content }, readers);
            }
        }

        const referenced = new Set([...items.flatMap((item) => item.missing), ...memory.map((item) => item.keyId)]);
        return { items, ...(memory.length && { memory }), keys: keys.filter((key) => referenced.has(key.keyId)) };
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
                case KeySyncKind.CONNECTOR:
                    await this.db.use(Connector, tx).updateById(update.id, { details: update.envelope });
                    break;
                case KeySyncKind.CONNECTOR_SECRET:
                    await this.db.use(Connector, tx).updateById(update.id, { secret: update.envelope });
                    break;
                case KeySyncKind.PROJECT_CONNECTOR:
                    await this.db.use(ProjectConnector, tx).updateById(update.id, { settings: update.envelope });
                    break;
                case KeySyncKind.AI_PROVIDER:
                    await this.db.use(AiProvider, tx).updateById(update.id, { secret: update.envelope });
                    break;
                case KeySyncKind.SKILL:
                    await this.db.use(SkillVersion, tx).updateById(update.id, { content: update.envelope });
                    break;
                case KeySyncKind.AGENT_CHANNEL:
                    await this.db.use(AgentChannel, tx).updateById(update.id, { secret: update.envelope });
                    break;
                case KeySyncKind.AGENT_CHANNEL_ACCESS:
                    await this.db.use(AgentChannel, tx).updateById(update.id, { access: update.envelope });
                    break;
                case KeySyncKind.MEMORY_LAYER:
                    await this.db.use(MemoryLayer, tx).updateById(update.id, { key: update.envelope });
                    break;
                case KeySyncKind.AGENT_IDENTITY:
                    await this.db.use(AgentConnection, tx).updateById(update.id, { identity: update.envelope });
                    break;
                case KeySyncKind.GIT_KEY:
                    await this.db.use(AgentGitKey, tx).updateById(update.id, { privateKey: update.envelope });
                    break;
                case KeySyncKind.PROJECT_ENVIRONMENT: {
                    //-- the list is written whole, the one environment's URL replaced
                    const project = await this.db.use(Project, tx).getById(update.id, { projection: ["id", "environments"] });
                    const environments = (project?.environments || []).map((environment) => (environment.name === update.environmentName ? { ...environment, url: update.envelope } : environment));
                    await this.db.use(Project, tx).updateById(update.id, { environments });
                    break;
                }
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
                case KeySyncKind.CONNECTOR:
                case KeySyncKind.CONNECTOR_SECRET: {
                    const connector = await this.db.use(Connector, tx).getById(update.id).catch(() => undefined);
                    return connector && { tenantId: connector.tenantId, envelope: update.kind === KeySyncKind.CONNECTOR ? connector.details : connector.secret };
                }
                case KeySyncKind.PROJECT_CONNECTOR: {
                    const item = await this.db.use(ProjectConnector, tx).getById(update.id).catch(() => undefined);
                    return item && { tenantId: item.tenantId, envelope: item.settings };
                }
                case KeySyncKind.AI_PROVIDER: {
                    const provider = await this.db.use(AiProvider, tx).getById(update.id).catch(() => undefined);
                    return provider && { tenantId: provider.tenantId, envelope: provider.secret };
                }
                case KeySyncKind.AGENT_CHANNEL:
                case KeySyncKind.AGENT_CHANNEL_ACCESS: {
                    const channel = await this.db.use(AgentChannel, tx).getById(update.id).catch(() => undefined);
                    return channel && { tenantId: channel.tenantId, envelope: update.kind === KeySyncKind.AGENT_CHANNEL ? channel.secret : channel.access };
                }
                case KeySyncKind.AGENT_IDENTITY: {
                    const connection = await this.db.use(AgentConnection, tx).getById(update.id).catch(() => undefined);
                    return connection && { tenantId: connection.tenantId, envelope: connection.identity };
                }
                case KeySyncKind.GIT_KEY: {
                    const key = await this.db.use(AgentGitKey, tx).getById(update.id).catch(() => undefined);
                    return key && { tenantId: key.tenantId, envelope: key.privateKey };
                }
                case KeySyncKind.PROJECT_ENVIRONMENT: {
                    const project = await this.db.use(Project, tx).getById(update.id).catch(() => undefined);
                    return project && { tenantId: project.tenantId, envelope: project.environments?.find((environment) => environment.name === update.environmentName)?.url };
                }
                case KeySyncKind.MEMORY_LAYER: {
                    const layer = await this.db.use(MemoryLayer, tx).getById(update.id).catch(() => undefined);
                    return layer && { tenantId: layer.tenantId, envelope: layer.key };
                }
                case KeySyncKind.SKILL: {
                    const version = await this.db.use(SkillVersion, tx).getById(update.id).catch(() => undefined);
                    const skill = version && (await this.db.use(Skill, tx).getOne({ _eq: { skillId: version.skillId } }, { projection: ["tenantId"] }));
                    return version && skill?.tenantId ? { tenantId: skill.tenantId, envelope: version.content } : undefined;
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
