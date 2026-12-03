import { Register } from "@clairejs/core";
import { AbstractDbAdapter, type ITransaction } from "@clairejs/orm";
import { AbstractService } from "@clairejs/server";

import {
    Agent,
    AgentConnection,
    AgentStatus,
    catalogEntry,
    ConnectionStatus,
    Connector,
    ConnectorAccess,
    ConnectorAuth,
    ConnectorKind,
    type ConnectorInfo,
    ConnectorScope,
    ConnectorStatus,
    type CreateConnectorBody,
    Project,
    ProjectConnector,
    type ProjectConnectorBody,
    type ProjectConnectorInfo,
    type ReportConnectionBody,
    Role,
    type RuntimeConnector,
    type UpdateConnectorBody,
    type UpdateProjectConnectorBody,
} from "common";

import { Errors } from "../utils/errors";
import { clearable, readsProject } from "./project-service";

const REF = /^[A-Za-z0-9_-]{16,32}$/;
const ACCESS = Object.values(ConnectorAccess);

export const accessOf = (connector: Pick<Connector, "secretaryAccess" | "pmAccess" | "engineerAccess">, role: Role): ConnectorAccess =>
    role === Role.SECRETARY ? connector.secretaryAccess : role === Role.PROJECT_MANAGER ? connector.pmAccess : connector.engineerAccess;

export const projectConnectorInfo = (item: ProjectConnector, connector: Connector): ProjectConnectorInfo => ({
    id: item.id,
    connectorId: connector.id,
    connectorRef: connector.ref,
    name: connector.name,
    kind: connector.kind,
    status: connector.status,
    ...(item.settings && { settings: item.settings }),
    ...(item.legacyChannel && { legacyChannel: true }),
});

type AgentRef = Pick<Agent, "id" | "name" | "role" | "status">;
type ProjectRef = Pick<Project, "id" | "pmId" | "engineerIds">;

//-- Connectors (design/connectors-plan.md §4). The rules live here: only the owner manages them; an agent is offered a
//-- connector when it is active, the agent's role is allowed, and it is company-wide or assigned to one of the agent's
//-- projects. Its details are sealed (key sync widens them to exactly the agents allowed).
@Register()
export class ConnectorService extends AbstractService {
    constructor(protected readonly db: AbstractDbAdapter) {
        super(db);
    }

    //-- the agents allowed to use a connector now
    allowed(connector: Connector, assignments: ProjectConnector[], projects: ProjectRef[], agents: AgentRef[]) {
        //-- one made from a catalog entry that is gone (withdrawn) is offered to no one
        if (connector.status !== ConnectorStatus.ACTIVE || !catalogEntry(connector.catalogId)) return [];
        const assigned = new Set(assignments.filter((item) => item.connectorId === connector.id).map((item) => item.projectId));
        return agents.filter(
            (agent) =>
                agent.status !== AgentStatus.DELETED &&
                accessOf(connector, agent.role) !== ConnectorAccess.NONE &&
                //-- a project's connector: its members, and the secretary (every project), as the per-role access allows
                (connector.scope === ConnectorScope.COMPANY || projects.some((project) => assigned.has(project.id) && readsProject(project, agent))),
        );
    }

    private async world(tenantId: string, tx?: ITransaction) {
        const [connectors, assignments, projects, agents] = await Promise.all([
            this.db.use(Connector, tx).getRecords({ _and: [{ _eq: { tenantId } }, { _in: { status: [ConnectorStatus.ACTIVE, ConnectorStatus.PAUSED] } }] }, { order: [{ createdAt: "asc" }] }),
            this.db.use(ProjectConnector, tx).getRecords({ _eq: { tenantId } }),
            this.db.use(Project, tx).getRecords({ _eq: { tenantId } }, { projection: ["id", "pmId", "engineerIds"] }),
            this.db.use(Agent, tx).getRecords({ _eq: { tenantId } }, { projection: ["id", "name", "role", "status"] }),
        ]);
        return { connectors, assignments, projects, agents };
    }

    async requireConnector(tenantId: string, id: string, tx?: ITransaction) {
        const connector = await this.db.use(Connector, tx).getById(id).catch(() => undefined);
        if (!connector || connector.tenantId !== tenantId || connector.status === ConnectorStatus.REMOVED) throw Errors.NOT_FOUND("Connector not found");
        return connector;
    }

    async list(tenantId: string): Promise<ConnectorInfo[]> {
        const { connectors, assignments, projects, agents } = await this.world(tenantId);
        const connections = await this.db.use(AgentConnection).getRecords({ _eq: { tenantId, status: ConnectionStatus.CONNECTED } }, { projection: ["agentId", "connectorId"] });
        return connectors.map((connector) => {
            const allowed = this.allowed(connector, assignments, projects, agents);
            return this.info(connector, assignments, allowed.length, connections.filter((item) => item.connectorId === connector.id && allowed.some((agent) => agent.id === item.agentId)).length);
        });
    }

    info(connector: Connector, assignments: ProjectConnector[], allowed: number, connected: number): ConnectorInfo {
        return {
            id: connector.id,
            ref: connector.ref,
            name: connector.name,
            kind: connector.kind,
            catalogId: connector.catalogId,
            scope: connector.scope,
            auth: connector.auth,
            status: connector.status,
            secretaryAccess: connector.secretaryAccess,
            pmAccess: connector.pmAccess,
            engineerAccess: connector.engineerAccess,
            ...(connector.details && { details: connector.details }),
            hasSecret: !!connector.secret,
            projectIds: assignments.filter((item) => item.connectorId === connector.id).map((item) => item.projectId),
            allowed,
            connected,
            createdAt: connector.createdAt,
        };
    }

    async infoOf(tenantId: string, id: string, tx?: ITransaction) {
        const { connectors, assignments, projects, agents } = await this.world(tenantId, tx);
        const connector = connectors.find((item) => item.id === id);
        if (!connector) throw Errors.NOT_FOUND("Connector not found");
        const allowed = this.allowed(connector, assignments, projects, agents);
        const connected = await this.db.use(AgentConnection, tx).getRecords({ _eq: { tenantId, connectorId: id, status: ConnectionStatus.CONNECTED } }, { projection: ["agentId"] });
        return this.info(connector, assignments, allowed.length, connected.filter((item) => allowed.some((agent) => agent.id === item.agentId)).length);
    }

    private checkAccess(body: Pick<UpdateConnectorBody, "secretaryAccess" | "pmAccess" | "engineerAccess">) {
        for (const value of [body.secretaryAccess, body.pmAccess, body.engineerAccess]) {
            if (value !== undefined && !ACCESS.includes(value)) throw Errors.BAD_USER_INPUT("Access is NONE, READ or READ_WRITE");
        }
    }

    async create(tenantId: string, body: CreateConnectorBody, tx: ITransaction) {
        if (!REF.test(body.ref)) throw Errors.BAD_USER_INPUT("A ref is 16–32 base64url characters");
        if (await this.db.use(Connector, tx).getOne({ _eq: { ref: body.ref } }, { projection: ["id"] })) throw Errors.BAD_USER_INPUT("That ref is taken");
        const entry = catalogEntry(body.catalogId);
        if (!entry) throw Errors.BAD_USER_INPUT("Unknown kind of connector");
        const name = body.name.trim();
        if (!name) throw Errors.BAD_USER_INPUT("A connector needs a name");
        this.checkAccess(body);
        if (body.auth === ConnectorAuth.SHARED && !body.secret) throw Errors.BAD_USER_INPUT("A shared credential is needed");
        const connector = await this.db.use(Connector, tx).createOne({
            tenantId,
            ref: body.ref,
            name,
            kind: entry.kind,
            catalogId: entry.id,
            scope: body.scope,
            auth: body.auth,
            status: ConnectorStatus.ACTIVE,
            secretaryAccess: body.secretaryAccess,
            pmAccess: body.pmAccess,
            engineerAccess: body.engineerAccess,
            details: body.details,
            ...((body.auth === ConnectorAuth.SHARED || entry.listener) && body.secret && { secret: body.secret }),
        });
        return connector;
    }

    async update(tenantId: string, id: string, body: UpdateConnectorBody, tx: ITransaction) {
        const connector = await this.requireConnector(tenantId, id, tx);
        this.checkAccess(body);
        if (body.status && ![ConnectorStatus.ACTIVE, ConnectorStatus.PAUSED].includes(body.status)) throw Errors.BAD_USER_INPUT("A connector is active or paused (remove it to remove it)");
        const auth = body.auth ?? connector.auth;
        if (auth === ConnectorAuth.SHARED && !(body.secret || connector.secret)) throw Errors.BAD_USER_INPUT("A shared credential is needed");
        const name = body.name?.trim();
        //-- the orm merges nested objects key by key: clear an envelope first so it is replaced whole
        if (body.details || body.secret) await this.db.use(Connector, tx).updateById(connector.id, clearable<Connector>({ ...(body.details && { details: null }), ...(body.secret && { secret: null }) }));
        await this.db.use(Connector, tx).updateById(connector.id, {
            ...(name && { name }),
            ...(body.scope && { scope: body.scope }),
            ...(body.auth && { auth: body.auth }),
            ...(body.secretaryAccess && { secretaryAccess: body.secretaryAccess }),
            ...(body.pmAccess && { pmAccess: body.pmAccess }),
            ...(body.engineerAccess && { engineerAccess: body.engineerAccess }),
            ...(body.details && { details: body.details }),
            ...(body.secret && { secret: body.secret }),
            ...(body.status && { status: body.status }),
        });
        return connector;
    }

    //-- removed for good: it leaves the projects and every agent's config; connections show as revoked
    async remove(tenantId: string, id: string, tx: ITransaction) {
        const connector = await this.requireConnector(tenantId, id, tx);
        await this.db.use(Connector, tx).updateById(connector.id, { status: ConnectorStatus.REMOVED });
        await this.db.use(ProjectConnector, tx).deleteMany({ _eq: { connectorId: connector.id } });
        await this.db.use(AgentConnection, tx).updateMany({ _eq: { connectorId: connector.id } }, { status: ConnectionStatus.REVOKED });
        return connector;
    }

    async connections(tenantId: string, id: string) {
        const { connectors, assignments, projects, agents } = await this.world(tenantId);
        const connector = connectors.find((item) => item.id === id);
        if (!connector) throw Errors.NOT_FOUND("Connector not found");
        const allowed = this.allowed(connector, assignments, projects, agents);
        const reported = await this.db.use(AgentConnection).getRecords({ _eq: { tenantId, connectorId: id } });
        const ids = [...new Set([...allowed.map((agent) => agent.id), ...reported.map((item) => item.agentId)])];
        return ids.flatMap((agentId) => {
            const agent = agents.find((item) => item.id === agentId);
            if (!agent || agent.status === AgentStatus.DELETED) return [];
            const connection = reported.find((item) => item.agentId === agentId);
            //-- reported, but no longer allowed: shown as revoked
            const status = connection && !allowed.some((item) => item.id === agentId) ? ConnectionStatus.REVOKED : connection?.status;
            return [{
                agentId,
                agentName: agent.name,
                role: agent.role,
                ...(status && { status }),
                ...(connection?.connectedAt && { connectedAt: connection.connectedAt }),
                ...(connection?.lastUsedAt && { lastUsedAt: connection.lastUsedAt }),
                ...(connection?.error && { error: connection.error }),
            }];
        });
    }

    //-- a project's connectors ------------------------------------------------------------------------------------------

    async ofProject(projectId: string, tx?: ITransaction): Promise<ProjectConnectorInfo[]> {
        const items = await this.db.use(ProjectConnector, tx).getRecords({ _eq: { projectId } }, { order: [{ createdAt: "asc" }] });
        const connectors = items.length ? await this.db.use(Connector, tx).getByIds([...new Set(items.map((item) => item.connectorId))]) : [];
        return items.flatMap((item) => {
            const connector = connectors.find((record) => record.id === item.connectorId && record.status !== ConnectorStatus.REMOVED);
            return connector ? [projectConnectorInfo(item, connector)] : [];
        });
    }

    async addToProject(tenantId: string, projectId: string, body: ProjectConnectorBody, tx: ITransaction) {
        const connector = await this.requireConnector(tenantId, body.connectorId, tx);
        if (await this.db.use(ProjectConnector, tx).getOne({ _eq: { projectId, connectorId: connector.id } }, { projection: ["id"] })) {
            throw Errors.BAD_USER_INPUT("The project already uses this connector");
        }
        await this.db.use(ProjectConnector, tx).createOne({ tenantId, projectId, connectorId: connector.id, ...(body.settings && { settings: body.settings }) });
        return connector;
    }

    async requireProjectConnector(tenantId: string, projectId: string, id: string, tx?: ITransaction) {
        const item = await this.db.use(ProjectConnector, tx).getById(id).catch(() => undefined);
        if (!item || item.tenantId !== tenantId || item.projectId !== projectId) throw Errors.NOT_FOUND("Not found");
        return item;
    }

    //-- new settings replace the old ones, sealed under the connector's context (a legacy channel's are re-sealed)
    async updateProjectConnector(tenantId: string, projectId: string, id: string, body: UpdateProjectConnectorBody, tx: ITransaction) {
        const item = await this.requireProjectConnector(tenantId, projectId, id, tx);
        if (body.settings) {
            await this.db.use(ProjectConnector, tx).updateById(item.id, clearable<ProjectConnector>({ settings: null, legacyChannel: null }));
            await this.db.use(ProjectConnector, tx).updateById(item.id, { settings: body.settings });
        }
        return item;
    }

    async removeFromProject(tenantId: string, projectId: string, id: string, tx: ITransaction) {
        const item = await this.requireProjectConnector(tenantId, projectId, id, tx);
        await this.db.use(ProjectConnector, tx).deleteById(item.id);
        return item;
    }

    //-- agents ----------------------------------------------------------------------------------------------------------

    //-- what this agent may use now, with its projects' settings
    async offeredTo(tenantId: string, agent: AgentRef): Promise<RuntimeConnector[]> {
        const { connectors, assignments, projects, agents } = await this.world(tenantId);
        const self = agents.find((item) => item.id === agent.id) || agent;
        const connections = await this.db.use(AgentConnection).getRecords({ _eq: { tenantId, agentId: agent.id } });
        return connectors
            .filter((connector) => this.allowed(connector, assignments, projects, [self]).length)
            .map((connector) => {
                const mine = assignments.filter((item) => item.connectorId === connector.id && projects.some((project) => project.id === item.projectId && readsProject(project, self)));
                const connection = connections.find((item) => item.connectorId === connector.id);
                const entry = catalogEntry(connector.catalogId);
                return {
                    id: connector.id,
                    ref: connector.ref,
                    name: connector.name,
                    kind: connector.kind,
                    catalogId: connector.catalogId,
                    auth: connector.auth,
                    access: accessOf(connector, self.role),
                    ...(connector.details && { details: connector.details }),
                    ...((connector.auth === ConnectorAuth.SHARED || entry?.listener) && connector.secret && { secret: connector.secret }),
                    ...(entry?.listener && connector.secret && { listener: true }),
                    projects: mine.map((item) => ({ projectId: item.projectId, ...(item.settings && { settings: item.settings }), ...(item.legacyChannel && { legacyChannel: true }) })),
                    ...(connection && { connection: connection.status }),
                    ...(entry && { guidance: entry.guidance }),
                    ...(entry?.secretEnv && { secretEnv: entry.secretEnv }),
                    ...(entry?.serverUrl && { serverUrl: entry.serverUrl }),
                };
            });
    }

    async report(tenantId: string, agent: AgentRef, connectorId: string, body: ReportConnectionBody) {
        const offered = (await this.offeredTo(tenantId, agent)).some((connector) => connector.id === connectorId);
        if (!offered && body.status !== ConnectionStatus.REVOKED) throw Errors.ACCESS_DENIED("This connector isn't offered to you");
        const now = Date.now();
        const existing = await this.db.use(AgentConnection).getOne({ _eq: { agentId: agent.id, connectorId } });
        const update = {
            status: body.status,
            ...(body.status === ConnectionStatus.CONNECTED && existing?.status !== ConnectionStatus.CONNECTED && { connectedAt: now }),
            ...(body.used && { lastUsedAt: now }),
            ...(body.error ? { error: body.error } : {}),
            ...(body.account && { account: body.account }),
        };
        if (existing) await this.db.use(AgentConnection).updateById(existing.id, update);
        else await this.db.use(AgentConnection).createOne({ tenantId, agentId: agent.id, connectorId, ...update });
    }

    //-- The agents a listening connector's events are for, by their own account on the provider (a Slack member id):
    //-- connected and still allowed. Empty when the company's app has no token (nothing listens).
    async listenerAccounts(tenantId: string, kind: ConnectorKind): Promise<Map<string, string>> {
        const { connectors, assignments, projects, agents } = await this.world(tenantId);
        const listening = connectors.filter((connector) => connector.kind === kind && connector.status === ConnectorStatus.ACTIVE && connector.secret && catalogEntry(connector.catalogId)?.listener);
        const accounts = new Map<string, string>();
        for (const connector of listening) {
            const allowed = new Set(this.allowed(connector, assignments, projects, agents).map((agent) => agent.id));
            const reported = await this.db.use(AgentConnection).getRecords({ _eq: { tenantId, connectorId: connector.id, status: ConnectionStatus.CONNECTED } }, { projection: ["agentId", "account"] });
            for (const connection of reported) {
                if (connection.account && allowed.has(connection.agentId)) accounts.set(connection.account, connection.agentId);
            }
        }
        return accounts;
    }
}
