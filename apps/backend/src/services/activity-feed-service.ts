import { Register } from "@clairejs/core";
import { AbstractDbAdapter, type QueryCondition } from "@clairejs/orm";
import { AbstractService } from "@clairejs/server";

import {
    Activity,
    type ActivityFeed,
    type ActivityFeedQuery,
    ActivityFilter,
    ActivityStatus,
    Agent,
    AgentStatus,
    Attention,
    type AttentionItem,
    AttentionState,
    Project,
} from "common";

const FEED_LIMIT = 200;

//-- Reads for Activities: open attention items and the activity feed, with agent and project names.
@Register()
export class ActivityFeedService extends AbstractService {
    constructor(protected readonly db: AbstractDbAdapter) {
        super(db);
    }

    async listAttention(tenantId: string): Promise<AttentionItem[]> {
        const items = await this.db
            .use(Attention)
            .getRecords({ _eq: { tenantId, state: AttentionState.OPEN } }, { order: [{ createdAt: "desc" }] });
        return await this.describe(tenantId, items);
    }

    async describe(tenantId: string, items: Attention[]): Promise<AttentionItem[]> {
        const { agents, projects } = await this.names(
            tenantId,
            items.map((item) => item.agentId),
            items.map((item) => item.projectId),
        );

        return items.map((item) => {
            const agent = item.agentId ? agents.get(item.agentId) : undefined;
            return {
                id: item.id,
                kind: item.kind,
                title: item.title,
                body: item.body,
                agentId: item.agentId,
                agentName: agent?.name,
                agentRole: agent?.role,
                projectId: item.projectId,
                projectName: item.projectId ? projects.get(item.projectId) : undefined,
                reply: item.reply,
                createdAt: item.createdAt,
            };
        });
    }

    async getFeed(tenantId: string, query: ActivityFeedQuery): Promise<ActivityFeed> {
        const conditions: QueryCondition<Activity>[] = [{ _eq: { tenantId } }];

        if (query.status === ActivityFilter.RUNNING) {
            conditions.push({ _eq: { status: ActivityStatus.RUNNING } });
        } else if (query.status === ActivityFilter.DONE) {
            conditions.push({ _eq: { status: ActivityStatus.DONE } });
        }

        if (query.agentId) {
            conditions.push({ _eq: { agentId: query.agentId } });
        }

        if (query.projectId) {
            conditions.push({ _eq: { projectId: query.projectId } });
        }

        const [activities, agents, projects] = await Promise.all([
            this.db.use(Activity).getRecords({ _and: conditions }, { order: [{ createdAt: "desc" }], limit: FEED_LIMIT }),
            this.db.use(Agent).getRecords({ _eq: { tenantId } }, { projection: ["id", "name", "status"], order: [{ createdAt: "asc" }] }),
            this.db.use(Project).getRecords({ _eq: { tenantId } }, { projection: ["id", "name"], order: [{ createdAt: "asc" }] }),
        ]);

        const agentNames = new Map(agents.map((agent) => [agent.id, agent.name]));
        const projectNames = new Map(projects.map((project) => [project.id, project.name]));

        return {
            items: activities.map((activity) => ({
                id: activity.id,
                agentId: activity.agentId,
                actor: (activity.agentId && agentNames.get(activity.agentId)) || activity.actor,
                verb: activity.verb,
                object: activity.object,
                projectName: activity.projectId ? projectNames.get(activity.projectId) : undefined,
                status: activity.status,
                createdAt: activity.createdAt,
            })),
            agents: agents.filter((agent) => agent.status !== AgentStatus.DELETED).map((agent) => ({ id: agent.id, name: agent.name })),
            projects: projects.map((project) => ({ id: project.id, name: project.name })),
        };
    }

    private async names(tenantId: string, agentIds: (string | undefined)[], projectIds: (string | undefined)[]) {
        const unique = (ids: (string | undefined)[]) => [...new Set(ids.filter((id): id is string => !!id))];
        const [agents, projects] = await Promise.all([
            unique(agentIds).length ? this.db.use(Agent).getByIds(unique(agentIds), { projection: ["id", "tenantId", "name", "role"] }) : [],
            unique(projectIds).length ? this.db.use(Project).getByIds(unique(projectIds), { projection: ["id", "tenantId", "name"] }) : [],
        ]);

        return {
            agents: new Map(agents.filter((agent) => agent.tenantId === tenantId).map((agent) => [agent.id, agent])),
            projects: new Map(projects.filter((project) => project.tenantId === tenantId).map((project) => [project.id, project.name])),
        };
    }
}
