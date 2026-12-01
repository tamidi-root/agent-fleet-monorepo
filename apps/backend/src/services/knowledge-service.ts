import { Register } from "@clairejs/core";
import { AbstractDbAdapter, type ITransaction } from "@clairejs/orm";
import { AbstractService } from "@clairejs/server";

import {
    Agent,
    AgentStatus,
    type KnowledgeEntry,
    KnowledgeItem,
    type KnowledgeListResponse,
    Project,
    RealtimeEventType,
    Role,
    type RuntimeKnowledgeResponse,
    type SaveKnowledgeBody,
    User,
} from "common";

import { Errors } from "../utils/errors";
import { AgentKeyService } from "./agent-key-service";
import { clearable, readsProject, writesProject } from "./project-service";
import { RealtimeEventService } from "./realtime/realtime-event-service";

//-- Knowledge (design/agent-runtime-plan.md §8): the company's (no project), read by every agent, and each project's,
//-- read by its members and the secretary. The owner writes any in the console; agents write through the runtime: the
//-- secretary anywhere, a PM in its own projects. Content is sealed by its writer; key sync adds the readers it misses.
@Register()
export class KnowledgeService extends AbstractService {
    constructor(
        protected readonly db: AbstractDbAdapter,
        private readonly agentKeys: AgentKeyService,
        private readonly realtime: RealtimeEventService,
    ) {
        super(db);
    }

    private async names(tenantId: string, ids: (string | undefined)[], tx?: ITransaction) {
        const wanted = [...new Set(ids.filter((id): id is string => !!id))];
        if (!wanted.length) return new Map<string, string>();
        const [users, agents] = await Promise.all([
            this.db.use(User, tx).getByIds(wanted, { projection: ["id", "displayName", "email"] }).catch(() => []),
            this.db.use(Agent, tx).getRecords({ _and: [{ _eq: { tenantId } }, { _in: { id: wanted } }] }, { projection: ["id", "name"] }),
        ]);
        return new Map<string, string>([...users.map((user): [string, string] => [user.id, user.displayName || user.email || ""]), ...agents.map((agent): [string, string] => [agent.id, agent.name])]);
    }

    //-- the console's list, with the keys of every agent that may have written an item (checked in the browser)
    async list(tenantId: string, tx?: ITransaction): Promise<KnowledgeListResponse> {
        const [items, projects] = await Promise.all([
            this.db.use(KnowledgeItem, tx).getRecords({ _eq: { tenantId } }, { order: [{ lastModified: "desc" }] }),
            this.db.use(Project, tx).getRecords({ _eq: { tenantId } }, { projection: ["id", "name"] }),
        ]);
        const names = await this.names(tenantId, items.flatMap((item) => [item.addedBy, item.updatedBy]), tx);
        const entry = (item: KnowledgeItem): KnowledgeEntry => {
            const project = item.projectId ? projects.find((candidate) => candidate.id === item.projectId) : undefined;
            const addedBy = item.addedBy && names.get(item.addedBy);
            const updatedBy = item.updatedBy && names.get(item.updatedBy);
            return {
                id: item.id,
                kind: item.kind,
                content: item.content,
                createdAt: item.createdAt,
                updatedAt: item.lastModified || item.createdAt,
                ...(project && { projectId: project.id, projectName: project.name }),
                ...(addedBy && { addedBy }),
                ...(updatedBy && { updatedBy }),
            };
        };
        const keys = (await Promise.all([...new Set(items.flatMap((item) => [item.addedBy, item.updatedBy]).filter((id): id is string => !!id))].map((id) => this.agentKeys.writersOf(tenantId, id, tx)))).flat();
        return {
            company: items.filter((item) => !item.projectId).map(entry),
            //-- a project's knowledge goes with the project
            projects: items.filter((item) => item.projectId && projects.some((project) => project.id === item.projectId)).map(entry),
            keys,
        };
    }

    private async requireProject(tenantId: string, projectId: string, tx?: ITransaction) {
        const project = await this.db.use(Project, tx).getById(projectId).catch(() => undefined);
        if (!project || project.tenantId !== tenantId) throw Errors.NOT_FOUND("Project not found");
        return project;
    }

    private async requireItem(tenantId: string, id: string, tx?: ITransaction) {
        const item = await this.db.use(KnowledgeItem, tx).getById(id).catch(() => undefined);
        if (!item || item.tenantId !== tenantId) throw Errors.NOT_FOUND("Knowledge not found");
        return item;
    }

    private async changed(tenantId: string, tx?: ITransaction) {
        //-- the console's list, and key sync (new content is sealed for some readers; the owner's browser adds the rest)
        await this.realtime.publish(tenantId, RealtimeEventType.KNOWLEDGE, { tx });
        await this.realtime.publish(tenantId, RealtimeEventType.KEY_SYNC, { tx });
    }

    //-- add (no id) or change an item, as `by` (a user in the console, or an agent allowed to)
    async save(tenantId: string, by: string, body: SaveKnowledgeBody, id?: string, tx?: ITransaction) {
        if (body.projectId) await this.requireProject(tenantId, body.projectId, tx);
        const target = body.projectId ? { projectId: body.projectId } : {};
        let saved: KnowledgeItem;
        if (id) {
            const item = await this.requireItem(tenantId, id, tx);
            await this.db.use(KnowledgeItem, tx).updateById(item.id, clearable<KnowledgeItem>({ projectId: body.projectId ?? null, kind: body.kind, content: body.content, updatedBy: by }));
            saved = { ...item, projectId: body.projectId, kind: body.kind, content: body.content, updatedBy: by };
        } else {
            saved = await this.db.use(KnowledgeItem, tx).createOne({ tenantId, ...target, kind: body.kind, content: body.content, addedBy: by, updatedBy: by });
        }
        await this.changed(tenantId, tx);
        return saved;
    }

    async remove(tenantId: string, id: string, tx?: ITransaction) {
        const item = await this.requireItem(tenantId, id, tx);
        await this.db.use(KnowledgeItem, tx).deleteById(item.id);
        await this.changed(tenantId, tx);
    }

    //-- agents ---------------------------------------------------------------------------------------------------------

    private async agentWorld(tenantId: string, agent: Pick<Agent, "id" | "role">, tx?: ITransaction) {
        const projects = await this.db.use(Project, tx).getRecords({ _eq: { tenantId } }, { projection: ["id", "name", "pmId", "engineerIds"] });
        return { reads: projects.filter((project) => readsProject(project, agent)), writes: projects.filter((project) => writesProject(project, agent)) };
    }

    //-- what an agent reads, and where it may write
    async forAgent(tenantId: string, agent: Pick<Agent, "id" | "role">, tx?: ITransaction): Promise<RuntimeKnowledgeResponse> {
        const { reads, writes } = await this.agentWorld(tenantId, agent, tx);
        const readable = new Set(reads.map((project) => project.id));
        const items = (await this.db.use(KnowledgeItem, tx).getRecords({ _eq: { tenantId } }, { order: [{ lastModified: "desc" }] })).filter(
            (item) => !item.projectId || readable.has(item.projectId),
        );
        const names = await this.names(tenantId, items.map((item) => item.addedBy), tx);
        return {
            items: items.map((item) => {
                const addedBy = item.addedBy && names.get(item.addedBy);
                return { id: item.id, kind: item.kind, content: item.content, updatedAt: item.lastModified || item.createdAt, ...(item.projectId && { projectId: item.projectId }), ...(addedBy && { addedBy }) };
            }),
            writesCompany: agent.role === Role.SECRETARY,
            writesProjects: writes.map((project) => project.id),
        };
    }

    //-- an agent's write: company knowledge by the secretary, a project's by the secretary or its PM
    async saveAsAgent(tenantId: string, agent: Pick<Agent, "id" | "role" | "status">, body: SaveKnowledgeBody, id?: string, tx?: ITransaction) {
        if (agent.status === AgentStatus.DELETED) throw Errors.ACCESS_DENIED();
        const { writes } = await this.agentWorld(tenantId, agent, tx);
        const allowed = (projectId?: string) => (projectId ? writes.some((project) => project.id === projectId) : agent.role === Role.SECRETARY);
        if (!allowed(body.projectId)) throw Errors.ACCESS_DENIED(body.projectId ? "Only the secretary and the project's PM write its knowledge" : "Only the secretary writes company knowledge");
        if (id) {
            const item = await this.requireItem(tenantId, id, tx);
            if (!allowed(item.projectId)) throw Errors.ACCESS_DENIED("You can't change that knowledge");
        }
        return await this.save(tenantId, agent.id, body, id, tx);
    }

    //-- for the agent's config: changes when anything it reads changes
    async versionFor(tenantId: string, agent: Pick<Agent, "id" | "role">, tx?: ITransaction) {
        const { reads } = await this.agentWorld(tenantId, agent, tx);
        const readable = new Set(reads.map((project) => project.id));
        const items = await this.db.use(KnowledgeItem, tx).getRecords({ _eq: { tenantId } }, { projection: ["id", "projectId", "lastModified"] });
        const mine = items.filter((item) => !item.projectId || readable.has(item.projectId));
        return `${mine.length}:${Math.max(0, ...mine.map((item) => item.lastModified || 0))}`;
    }
}
