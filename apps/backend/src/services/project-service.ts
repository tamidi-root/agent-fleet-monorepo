import { Register } from "@clairejs/core";
import { AbstractDbAdapter, type ITransaction } from "@clairejs/orm";
import { AbstractService } from "@clairejs/server";

import {
    isAgentInactive,
    Agent,
    AgentChannel,
    AgentStatus,
    Attention,
    AttentionState,
    KnowledgeItem,
    MemoryLayer,
    PRODUCTION_ENVIRONMENT,
    Project,
    type ProjectAgent,
    PROJECT_ENVIRONMENT_NAME,
    PROJECT_ENVIRONMENTS_MAX,
    type ProjectEnvironment,
    type ProjectEnvironmentInfo,
    Connector,
    ConnectorKind,
    ConnectorStatus,
    ProjectConnector,
    type ProjectConnectorInfo,
    type ProjectDetail,
    type ProjectSummary,
    Role,
    Task,
    User,
} from "common";

import { Errors } from "../utils/errors";
import { UploadService } from "./upload-service";

//-- the orm clears a field when it is written as null
export type Clearable<T> = { [K in keyof T]?: T[K] | null };
export const clearable = <T>(update: Clearable<T>) => update as Partial<T>;

//-- the project's code host connector (its repository shows in the list); settings are an envelope, opened in the browser
const CODE_KINDS = [ConnectorKind.GITHUB, ConnectorKind.AZURE_DEVOPS];
const connectorsOf = (projectId: string, items: ProjectConnector[], connectors: Connector[]): ProjectConnectorInfo[] =>
    items
        .filter((item) => item.projectId === projectId)
        .flatMap((item) => {
            const connector = connectors.find((record) => record.id === item.connectorId && record.status !== ConnectorStatus.REMOVED);
            return connector
                ? [{ id: item.id, connectorId: connector.id, connectorRef: connector.ref, name: connector.name, kind: connector.kind, status: connector.status, ...(item.settings && { settings: item.settings }), ...(item.legacyChannel && { legacyChannel: true }) }]
                : [];
        });

const skillId = (ref: string) => (ref.lastIndexOf("@") < 0 ? ref : ref.slice(0, ref.lastIndexOf("@")));

//-- every agent has these; they say nothing about fit for a project or a hand-over
const BASE_SKILLS = ["team-chat", "email"];

export const isMember = (project: Pick<Project, "pmId" | "engineerIds">, agentId: string) =>
    project.pmId === agentId || !!project.engineerIds?.includes(agentId);

//-- who reads a project (its goal, team, knowledge, which connectors it uses): its members, and the secretary, who
//-- keeps the company's picture for the owner
export const readsProject = (project: Pick<Project, "pmId" | "engineerIds">, agent: { id: string; role: Role }) =>
    agent.role === Role.SECRETARY || isMember(project, agent.id);

//-- A project's environments, as the tenant owner or its PM sets them (docs/agent-git-access-plan.md §3.2): the whole
//-- list each time. Only the tenant owner lets the PM test production: the PM keeps that as it was.
export const checkEnvironments = (current: ProjectEnvironment[], next: ProjectEnvironmentInfo[], byOwner: boolean): ProjectEnvironment[] => {
    if (next.length > PROJECT_ENVIRONMENTS_MAX) throw Errors.BAD_USER_INPUT(`A project has at most ${PROJECT_ENVIRONMENTS_MAX} environments`);
    const names = new Set<string>();
    return next.map((environment) => {
        const name = environment.name.trim().toLowerCase();
        if (!PROJECT_ENVIRONMENT_NAME.test(name)) throw Errors.BAD_USER_INPUT("An environment's name is lowercase letters, digits and dashes (e.g. staging)");
        if (names.has(name)) throw Errors.BAD_USER_INPUT(`Two environments named ${name}`);
        names.add(name);
        if (!environment.url || !Array.isArray(environment.url.wraps)) throw Errors.BAD_USER_INPUT("An environment has its URL, sealed");
        const pmMayTest = environment.pmMayTest === true;
        if (!byOwner && name === PRODUCTION_ENVIRONMENT) {
            const before = current.find((item) => item.name === PRODUCTION_ENVIRONMENT)?.pmMayTest ?? false;
            if (pmMayTest !== before) throw Errors.ACCESS_DENIED("Only the tenant owner lets the PM test production");
        }
        return { name, url: environment.url, pmMayTest };
    });
};

//-- who writes a project's knowledge: the secretary, and the project's PM (the owner always can, in the console)
export const writesProject = (project: Pick<Project, "pmId">, agent: { id: string; role: Role }) => agent.role === Role.SECRETARY || project.pmId === agent.id;

@Register()
export class ProjectService extends AbstractService {
    constructor(
        protected readonly db: AbstractDbAdapter,
        private readonly uploadService: UploadService,
    ) {
        super(db);
    }

    //-- `id` in project routes is the project's record id; it must belong to the company
    async requireProject(tenantId: string, id: string, tx?: ITransaction) {
        const project = await this.db
            .use(Project, tx)
            .getById(id)
            .catch(() => undefined);

        if (!project || project.tenantId !== tenantId) {
            throw Errors.NOT_FOUND("Project not found");
        }

        return project;
    }

    //-- PMs and engineers of the company (not deleted), with the projects each one is on
    async listAgents(tenantId: string, tx?: ITransaction): Promise<ProjectAgent[]> {
        const [agents, projects] = await Promise.all([
            this.db.use(Agent, tx).getRecords(
                { _and: [{ _eq: { tenantId } }, { _in: { role: [Role.PROJECT_MANAGER, Role.ENGINEER] } }, { _neq: { status: AgentStatus.DELETED } }] },
                { projection: ["id", "name", "role", "status", "skills", "activity", "avatar"], order: [{ name: "asc" }] },
            ),
            this.db.use(Project, tx).getRecords({ _eq: { tenantId } }, { projection: ["id", "name", "pmId", "engineerIds"], order: [{ createdAt: "asc" }] }),
        ]);

        const withAvatar = agents.filter((agent) => agent.avatar);
        const urls = withAvatar.length ? await this.uploadService.publicUrls(withAvatar.map((agent) => agent.avatar)) : [];
        const avatarOf = (id: string) => urls[withAvatar.findIndex((agent) => agent.id === id)] || undefined;

        return agents.map((agent) => ({
            id: agent.id,
            ...(avatarOf(agent.id) && { avatarUrl: avatarOf(agent.id) }),
            name: agent.name,
            role: agent.role,
            status: agent.status,
            skills: (agent.skills || []).map(skillId).filter((skill) => !BASE_SKILLS.includes(skill)),
            projects: projects.filter((project) => isMember(project, agent.id)).map((project) => ({ id: project.id, name: project.name })),
            activity: agent.activity,
        }));
    }

    private summarize(project: Project, agents: ProjectAgent[], code?: ProjectConnectorInfo): ProjectSummary {
        const ref = (agent: ProjectAgent) => ({ id: agent.id, name: agent.name, ...(agent.avatarUrl && { avatarUrl: agent.avatarUrl }) });
        const pm = agents.find((agent) => agent.id === project.pmId);

        return {
            id: project.id,
            name: project.name,
            goal: project.goal,
            ...(code && { code }),
            status: project.status,
            pm: pm && ref(pm),
            engineers: (project.engineerIds || []).flatMap((id) => agents.filter((agent) => agent.id === id).map(ref)),
            budgetCents: project.budgetCents,
            spendCents: project.spendCents || 0,
            lastActivityAt: project.lastActivityAt,
            createdAt: project.createdAt,
        };
    }

    async listSummaries(tenantId: string): Promise<ProjectSummary[]> {
        const [projects, agents, items, connectors] = await Promise.all([
            this.db.use(Project).getRecords({ _eq: { tenantId } }, { order: [{ createdAt: "desc" }] }),
            this.listAgents(tenantId),
            this.db.use(ProjectConnector).getRecords({ _eq: { tenantId } }, { order: [{ createdAt: "asc" }] }),
            this.db.use(Connector).getRecords({ _eq: { tenantId } }),
        ]);

        return projects.map((project) => this.summarize(project, agents, connectorsOf(project.id, items, connectors).find((item) => CODE_KINDS.includes(item.kind))));
    }

    async getDetail(tenantId: string, id: string, userId: string, tx?: ITransaction): Promise<ProjectDetail> {
        const project = await this.requireProject(tenantId, id, tx);
        const [agents, items, connectors, tasks] = await Promise.all([
            this.listAgents(tenantId, tx),
            this.db.use(ProjectConnector, tx).getRecords({ _eq: { projectId: project.id } }, { order: [{ createdAt: "asc" }] }),
            this.db.use(Connector, tx).getRecords({ _eq: { tenantId } }),
            this.db.use(Task, tx).count({ _eq: { projectId: project.id } }),
        ]);

        const memberIds = [project.pmId, ...(project.engineerIds || [])].filter((id): id is string => !!id);
        const projectConnectors = connectorsOf(project.id, items, connectors);
        return {
            ...this.summarize(project, agents, projectConnectors.find((item) => CODE_KINDS.includes(item.kind))),
            tags: project.tags || [],
            askBeforeDeploy: !!project.askBeforeDeploy,
            environments: project.environments || [],
            members: memberIds.flatMap((id) => agents.filter((agent) => agent.id === id)),
            connectors: projectConnectors,
            hasTasks: tasks > 0,
        };
    }

    //-- the project's environments, replaced whole: by the tenant owner, or by the project's PM (byOwner false)
    async setEnvironments(project: Project, environments: ProjectEnvironmentInfo[], byOwner: boolean, tx?: ITransaction) {
        const next = checkEnvironments(project.environments || [], environments, byOwner);
        await this.db.use(Project, tx).updateById(project.id, clearable<Project>({ environments: null }));
        await this.db.use(Project, tx).updateById(project.id, { environments: next, lastActivityAt: Date.now() });
        return next;
    }

    //-- Only a project without tasks: its connectors and knowledge go with it, agents' chat channels drop it,
    //-- and what it still asks of the owner is closed. Activities stay as history.
    async remove(tenantId: string, id: string, tx: ITransaction) {
        const project = await this.requireProject(tenantId, id, tx);
        if (await this.db.use(Task, tx).count({ _eq: { projectId: project.id } })) {
            throw Errors.BAD_USER_INPUT("A project with tasks can't be deleted");
        }

        await this.db.use(ProjectConnector, tx).deleteMany({ _eq: { projectId: project.id } });
        await this.db.use(KnowledgeItem, tx).deleteMany({ _eq: { projectId: project.id } });
        //-- its shared memory layer (docs/shared-memory-plan.md): the folder stays in the company's storage, as agents' do
        await this.db.use(MemoryLayer, tx).deleteMany({ _eq: { tenantId, projectId: project.id } });
        await this.db.use(Attention, tx).updateMany({ _and: [{ _eq: { tenantId, projectId: project.id } }, { _eq: { state: AttentionState.OPEN } }] }, { state: AttentionState.DISMISSED });
        for (const channel of await this.db.use(AgentChannel, tx).getRecords({ _eq: { tenantId } }, { projection: ["id", "projectIds"] })) {
            if (channel.projectIds?.includes(project.id)) {
                await this.db.use(AgentChannel, tx).updateById(channel.id, { projectIds: channel.projectIds.filter((projectId) => projectId !== project.id) });
            }
        }
        await this.db.use(Project, tx).deleteById(project.id);
        return project;
    }

    //-- agents of the company that can join a project in the given role
    //-- `leaving`: agents being removed from a project, which a deactivated agent may be
    async requireAgents(tenantId: string, ids: string[], tx?: ITransaction, leaving = false) {
        if (!ids.length) {
            return [];
        }

        const agents = await this.db.use(Agent, tx).getByIds([...new Set(ids)], { projection: ["id", "tenantId", "name", "role", "status"] });

        if (agents.length !== new Set(ids).size || agents.some((agent) => agent.tenantId !== tenantId || agent.status === AgentStatus.DELETED)) {
            throw Errors.NOT_FOUND("Agent not found");
        }

        //-- a deactivated agent keeps its projects but joins no new one
        const inactive = leaving ? undefined : agents.find((agent) => isAgentInactive(agent.status));
        if (inactive) {
            throw Errors.AGENT_INACTIVE(`${inactive.name} is deactivated. Reactivate it first.`);
        }

        return agents;
    }
}
