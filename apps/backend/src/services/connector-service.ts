import { Register } from "@clairejs/core";
import { AbstractDbAdapter, type ITransaction } from "@clairejs/orm";
import { AbstractService } from "@clairejs/server";

import {
    Agent,
    AgentConnection,
    AgentMailbox,
    AgentStatus,
    catalogEntry,
    isGivenPerAgent,
    type SignInSpec,
    ConnectionStatus,
    Connector,
    ConnectorAccess,
    ConnectorAuth,
    ConnectorKind,
    type ConnectorInfo,
    ConnectorStatus,
    CONNECTOR_CHOICES,
    type CreateConnectorBody,
    type Envelope,
    GIT_KINDS,
    isAgentInactive,
    Project,
    ProjectConnector,
    type ProjectConnectorBody,
    type ProjectConnectorInfo,
    type ReportConnectionBody,
    Role,
    type RuntimeConnector,
    SignInState,
    type UpdateConnectorBody,
    type UpdateProjectConnectorBody,
} from "common";

import { config } from "../config/config";
import { Errors } from "../utils/errors";
import { clearable, readsProject } from "./project-service";

const REF = /^[A-Za-z0-9_-]{16,32}$/;
const ACCESS = Object.values(ConnectorAccess);
//-- the access that uses a connector's API through its shared token
const API_ACCESS = [ConnectorAccess.READ, ConnectorAccess.READ_WRITE];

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
type MailboxRef = Pick<AgentMailbox, "agentId" | "connectorId">;

//-- an inbox (docs/agent-mail-plan.md) or the tenant owner's chat (design/google-chat-read-plan.md): given to agents
//-- one by one, never by role or project, and read-only
export const isGivenConnector = (connector: Pick<Connector, "catalogId">) => isGivenPerAgent(catalogEntry(connector.catalogId));

//-- the catalog's sign-in as the keeper gets it: with our client's secret when the client is ours and confidential
const keeperSignIn = (spec: SignInSpec): SignInSpec => {
    const secret = spec.secret && config[spec.secret];
    return secret ? { ...spec, clientSecret: secret } : spec;
};

//-- a sealed part from the browser: an envelope with its wraps
export const isSealed = (value: Envelope | undefined): value is Envelope => !!value && typeof value === "object" && Array.isArray(value.wraps);

//-- The agent that keeps the company's sign-ins (docs/connector-sign-in-plan.md §3): its secretary, while it is hired
//-- and active. A deactivated secretary refreshes nothing, so it keeps nothing.
export const keeperOf = <T extends Pick<Agent, "role" | "status">>(agents: T[]) => agents.find((agent) => agent.role === Role.SECRETARY && agent.status !== AgentStatus.DELETED && !isAgentInactive(agent.status));

//-- a connector the keeper keeps: active, from a catalog entry with a sign-in
export const keeps = (connector: Pick<Connector, "status" | "catalogId">) => connector.status === ConnectorStatus.ACTIVE && !!catalogEntry(connector.catalogId)?.signIn;

//-- Connectors (design/connectors-plan.md §4). The rules live here: only the owner manages them; an agent is offered a
//-- connector when it is active, the agent's role is allowed, and it is assigned to one of the agent's projects. Its
//-- details are sealed (key sync widens them to exactly the agents allowed).
@Register()
export class ConnectorService extends AbstractService {
    constructor(protected readonly db: AbstractDbAdapter) {
        super(db);
    }

    //-- the agents allowed to use a connector now (an inbox: the agents it is given to)
    allowed(connector: Connector, assignments: ProjectConnector[], projects: ProjectRef[], agents: AgentRef[], mailboxes: MailboxRef[] = []) {
        //-- one made from a catalog entry that is gone (withdrawn) is offered to no one
        if (connector.status !== ConnectorStatus.ACTIVE || !catalogEntry(connector.catalogId)) return [];
        if (isGivenConnector(connector)) {
            return agents.filter((agent) => agent.status !== AgentStatus.DELETED && mailboxes.some((item) => item.agentId === agent.id && item.connectorId === connector.id));
        }
        const assigned = new Set(assignments.filter((item) => item.connectorId === connector.id).map((item) => item.projectId));
        return agents.filter(
            (agent) =>
                agent.status !== AgentStatus.DELETED &&
                accessOf(connector, agent.role) !== ConnectorAccess.NONE &&
                //-- the secretary works company-wide: hers on its access alone; a PM or engineer through a project of theirs that uses it
                (agent.role === Role.SECRETARY || projects.some((project) => assigned.has(project.id) && readsProject(project, agent))),
        );
    }

    private async world(tenantId: string, tx?: ITransaction) {
        const [connectors, assignments, projects, agents, mailboxes] = await Promise.all([
            this.db.use(Connector, tx).getRecords({ _and: [{ _eq: { tenantId } }, { _in: { status: [ConnectorStatus.ACTIVE, ConnectorStatus.PAUSED] } }] }, { order: [{ createdAt: "asc" }] }),
            this.db.use(ProjectConnector, tx).getRecords({ _eq: { tenantId } }),
            this.db.use(Project, tx).getRecords({ _eq: { tenantId } }, { projection: ["id", "pmId", "engineerIds"] }),
            this.db.use(Agent, tx).getRecords({ _eq: { tenantId } }, { projection: ["id", "name", "role", "status"] }),
            this.db.use(AgentMailbox, tx).getRecords({ _eq: { tenantId } }, { projection: ["agentId", "connectorId"] }),
        ]);
        return { connectors, assignments, projects, agents, mailboxes };
    }

    async requireConnector(tenantId: string, id: string, tx?: ITransaction) {
        const connector = await this.db.use(Connector, tx).getById(id).catch(() => undefined);
        if (!connector || connector.tenantId !== tenantId || connector.status === ConnectorStatus.REMOVED) throw Errors.NOT_FOUND("Connector not found");
        return connector;
    }

    async list(tenantId: string): Promise<ConnectorInfo[]> {
        const { connectors, assignments, projects, agents, mailboxes } = await this.world(tenantId);
        const connections = await this.db.use(AgentConnection).getRecords({ _eq: { tenantId, status: ConnectionStatus.CONNECTED } }, { projection: ["agentId", "connectorId"] });
        return connectors.map((connector) => {
            const allowed = this.allowed(connector, assignments, projects, agents, mailboxes);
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
            auth: connector.auth,
            status: connector.status,
            secretaryAccess: connector.secretaryAccess,
            pmAccess: connector.pmAccess,
            engineerAccess: connector.engineerAccess,
            ...(connector.details && { details: connector.details }),
            hasSecret: !!connector.secret,
            ...(connector.signedInAt && { signedInAt: connector.signedInAt }),
            signInState: connector.signInState,
            ...(connector.tokenExpiresAt && { tokenExpiresAt: connector.tokenExpiresAt }),
            ...(connector.client && { client: connector.client }),
            projectIds: assignments.filter((item) => item.connectorId === connector.id).map((item) => item.projectId),
            allowed,
            connected,
            createdAt: connector.createdAt,
        };
    }

    async infoOf(tenantId: string, id: string, tx?: ITransaction) {
        const { connectors, assignments, projects, agents, mailboxes } = await this.world(tenantId, tx);
        const connector = connectors.find((item) => item.id === id);
        if (!connector) throw Errors.NOT_FOUND("Connector not found");
        const allowed = this.allowed(connector, assignments, projects, agents, mailboxes);
        const connected = await this.db.use(AgentConnection, tx).getRecords({ _eq: { tenantId, connectorId: id, status: ConnectionStatus.CONNECTED } }, { projection: ["agentId"] });
        return this.info(connector, assignments, allowed.length, connected.filter((item) => allowed.some((agent) => agent.id === item.agentId)).length);
    }

    //-- git-only access is for a code host (GitHub, Azure DevOps)
    private checkAccess(body: Pick<UpdateConnectorBody, "secretaryAccess" | "pmAccess" | "engineerAccess">, kind: ConnectorKind) {
        for (const value of [body.secretaryAccess, body.pmAccess, body.engineerAccess]) {
            if (value !== undefined && !ACCESS.includes(value)) throw Errors.BAD_USER_INPUT("Access is NONE, READ, READ_WRITE or GIT");
            if (value === ConnectorAccess.GIT && !GIT_KINDS.includes(kind)) throw Errors.BAD_USER_INPUT("Git-only access is for GitHub and Azure DevOps");
        }
    }

    async create(tenantId: string, body: CreateConnectorBody, tx: ITransaction) {
        if (!REF.test(body.ref)) throw Errors.BAD_USER_INPUT("A ref is 16–32 base64url characters");
        if (await this.db.use(Connector, tx).getOne({ _eq: { ref: body.ref } }, { projection: ["id"] })) throw Errors.BAD_USER_INPUT("That ref is taken");
        //-- only what the add form offers: retired and unknown entries are refused
        const entry = CONNECTOR_CHOICES.find((item) => item.id === body.catalogId);
        if (!entry) throw Errors.BAD_USER_INPUT("Unknown kind of connector");
        const name = body.name.trim();
        if (!name) throw Errors.BAD_USER_INPUT("A connector needs a name");
        this.checkAccess(body, entry.kind);
        //-- an inbox is given to agents on their Communication tab, never by role
        const roleAccess = isGivenPerAgent(entry)
            ? { secretaryAccess: ConnectorAccess.NONE, pmAccess: ConnectorAccess.NONE, engineerAccess: ConnectorAccess.NONE }
            : { secretaryAccess: body.secretaryAccess, pmAccess: body.pmAccess, engineerAccess: body.engineerAccess };
        if (body.auth !== entry.auth) throw Errors.BAD_USER_INPUT("A connector's sign-in is its catalog entry's");
        if (!isSealed(body.details)) throw Errors.BAD_USER_INPUT("The details come sealed");
        //-- only the secretary exchanges and refreshes the token: without one, nobody could sign in
        if (entry.signIn) {
            const agents = await this.db.use(Agent, tx).getRecords({ _eq: { tenantId, role: Role.SECRETARY } }, { projection: ["id", "role", "status"] });
            if (!keeperOf(agents)) throw Errors.SECRETARY_REQUIRED("Hire a secretary first: it keeps the connector's sign-in");
        }
        return await this.db.use(Connector, tx).createOne({
            tenantId,
            ref: body.ref,
            name,
            kind: entry.kind,
            catalogId: entry.id,
            auth: entry.auth,
            status: ConnectorStatus.ACTIVE,
            ...roleAccess,
            details: body.details,
            signInState: SignInState.NOT_SIGNED_IN,
            tokenVersion: 0,
        });
    }

    async update(tenantId: string, id: string, body: UpdateConnectorBody, tx: ITransaction) {
        const connector = await this.requireConnector(tenantId, id, tx);
        this.checkAccess(body, connector.kind);
        if (body.status && ![ConnectorStatus.ACTIVE, ConnectorStatus.PAUSED].includes(body.status)) throw Errors.BAD_USER_INPUT("A connector is active or paused (remove it to remove it)");
        if (body.auth && body.auth !== connector.auth) throw Errors.BAD_USER_INPUT("A connector's sign-in is its catalog entry's");
        if (body.details && !isSealed(body.details)) throw Errors.BAD_USER_INPUT("The details come sealed");
        const name = body.name?.trim();
        const mail = isGivenConnector(connector);
        //-- the orm merges nested objects key by key: clear an envelope first so it is replaced whole
        if (body.details) await this.db.use(Connector, tx).updateById(connector.id, clearable<Connector>({ details: null }));
        //-- new inbox settings: not tested until the agents' computers log in with them again
        if (body.details && mail) await this.db.use(AgentConnection, tx).deleteMany({ _eq: { connectorId: connector.id } });
        await this.db.use(Connector, tx).updateById(connector.id, {
            ...(name && { name }),
            ...(!mail && body.secretaryAccess && { secretaryAccess: body.secretaryAccess }),
            ...(!mail && body.pmAccess && { pmAccess: body.pmAccess }),
            ...(!mail && body.engineerAccess && { engineerAccess: body.engineerAccess }),
            ...(body.details && { details: body.details }),
            ...(body.status && { status: body.status }),
        });
        return connector;
    }

    //-- removed for good: it leaves the projects and every agent's config; connections show as revoked
    async remove(tenantId: string, id: string, tx: ITransaction) {
        const connector = await this.requireConnector(tenantId, id, tx);
        await this.db.use(Connector, tx).updateById(connector.id, { status: ConnectorStatus.REMOVED });
        await this.db.use(ProjectConnector, tx).deleteMany({ _eq: { connectorId: connector.id } });
        await this.db.use(AgentMailbox, tx).deleteMany({ _eq: { connectorId: connector.id } });
        await this.db.use(AgentConnection, tx).updateMany({ _eq: { connectorId: connector.id } }, { status: ConnectionStatus.REVOKED });
        return connector;
    }

    async connections(tenantId: string, id: string) {
        const { connectors, assignments, projects, agents, mailboxes } = await this.world(tenantId);
        const connector = connectors.find((item) => item.id === id);
        if (!connector) throw Errors.NOT_FOUND("Connector not found");
        const allowed = this.allowed(connector, assignments, projects, agents, mailboxes);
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
        if (isGivenConnector(connector)) throw Errors.BAD_USER_INPUT("An inbox is given to agents on their Communication tab, not to a project");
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

    //-- the agents to seal a connector's access token for: those allowed to use it now through its API (git access is
    //-- the agent's SSH key, not the token)
    readers(connector: Connector, assignments: ProjectConnector[], projects: ProjectRef[], agents: AgentRef[], mailboxes: MailboxRef[] = []) {
        if (isGivenConnector(connector)) return this.allowed(connector, assignments, projects, agents, mailboxes);
        return this.allowed(connector, assignments, projects, agents).filter((agent) => API_ACCESS.includes(accessOf(connector, agent.role)));
    }

    //-- What this agent may use now, with its projects' settings. The keeper (the secretary) also gets every sign-in
    //-- connector, whatever its own access, with what it needs to exchange, refresh and list: the client, the refresh
    //-- token, the catalog's sign-in and the agents to seal the access token for. No other agent ever gets those.
    async offeredTo(tenantId: string, agent: AgentRef): Promise<RuntimeConnector[]> {
        const { connectors, assignments, projects, agents, mailboxes } = await this.world(tenantId);
        const self = agents.find((item) => item.id === agent.id) || agent;
        const keeper = keeperOf(agents)?.id === self.id;
        const connections = await this.db.use(AgentConnection).getRecords({ _eq: { tenantId, agentId: agent.id } });
        return connectors
            .filter((connector) => this.allowed(connector, assignments, projects, [self], mailboxes).length || (keeper && keeps(connector)))
            .map((connector) => {
                const allowed = this.allowed(connector, assignments, projects, [self], mailboxes).length > 0;
                const mine = allowed ? assignments.filter((item) => item.connectorId === connector.id && projects.some((project) => project.id === item.projectId && readsProject(project, self))) : [];
                const connection = connections.find((item) => item.connectorId === connector.id);
                const entry = catalogEntry(connector.catalogId);
                const keeping = keeper && keeps(connector);
                //-- an inbox is read-only, for the agents it is given to
                const access = !allowed ? ConnectorAccess.NONE : isGivenConnector(connector) ? ConnectorAccess.READ : accessOf(connector, self.role);
                return {
                    id: connector.id,
                    ref: connector.ref,
                    name: connector.name,
                    kind: connector.kind,
                    catalogId: connector.catalogId,
                    auth: connector.auth,
                    access,
                    ...(connector.details && { details: connector.details }),
                    //-- the access token: for its API's users and the keeper (git access is the agent's SSH key)
                    ...(connector.auth === ConnectorAuth.SHARED && connector.secret && (keeping || API_ACCESS.includes(access)) && { secret: connector.secret }),
                    signInState: connector.signInState,
                    tokenVersion: connector.tokenVersion,
                    ...(connector.tokenExpiresAt && { tokenExpiresAt: connector.tokenExpiresAt }),
                    ...(connector.tokenIssuedAt && { tokenIssuedAt: connector.tokenIssuedAt }),
                    ...(keeping && {
                        keeper: true,
                        ...(connector.client && { client: connector.client }),
                        ...(connector.refresh && { refresh: connector.refresh }),
                        readers: this.readers(connector, assignments, projects, agents, mailboxes).map((item) => item.id),
                        ...(entry?.signIn && { signIn: keeperSignIn(entry.signIn) }),
                    }),
                    ...(entry?.pickers && { pickers: entry.pickers }),
                    ...(entry?.deniedArgs && { deniedArgs: entry.deniedArgs }),
                    projects: mine.map((item) => ({ projectId: item.projectId, ...(item.settings && { settings: item.settings }), ...(item.legacyChannel && { legacyChannel: true }) })),
                    ...(connection && { connection: connection.status }),
                    ...(entry && { guidance: entry.guidance }),
                    ...(entry?.serverUrl && { serverUrl: entry.serverUrl }),
                    ...(entry?.local && { local: entry.local }),
                    ...(entry?.serverHeaders && { serverHeaders: entry.serverHeaders }),
                    ...(entry?.skills?.length && { skills: entry.skills }),
                };
            });
    }

    //-- true when it is an inbox (its agent's Communication tab shows the report)
    async report(tenantId: string, agent: AgentRef, connectorId: string, body: ReportConnectionBody): Promise<boolean> {
        const found = (await this.offeredTo(tenantId, agent)).find((connector) => connector.id === connectorId);
        const offered = !!found;
        if (!offered && body.status !== ConnectionStatus.REVOKED) throw Errors.ACCESS_DENIED("This connector isn't offered to you");
        const now = Date.now();
        const existing = await this.db.use(AgentConnection).getOne({ _eq: { agentId: agent.id, connectorId } });
        const update = {
            status: body.status,
            ...(body.status === ConnectionStatus.CONNECTED && existing?.status !== ConnectionStatus.CONNECTED && { connectedAt: now }),
            ...(body.used && { lastUsedAt: now }),
            ...(body.error ? { error: body.error } : {}),
        };
        //-- connected again: the last failure's category no longer holds
        if (existing) await this.db.use(AgentConnection).updateById(existing.id, body.status === ConnectionStatus.CONNECTED && existing.error ? clearable<AgentConnection>({ ...update, error: null }) : update);
        else await this.db.use(AgentConnection).createOne({ tenantId, agentId: agent.id, connectorId, ...update });
        return !!found && isGivenPerAgent(catalogEntry(found.catalogId));
    }
}
