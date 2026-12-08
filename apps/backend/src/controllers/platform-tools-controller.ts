import { IdParam } from "@clairejs/core";
import { AbstractDbAdapter } from "@clairejs/orm";
import { AbstractHttpController, ApiDescription, ApiResponse, Controller, Get, type HttpRequest, Params, Raw, ResponseBuilder } from "@clairejs/server";

import {
    Agent,
    AgentStatus,
    Project,
    ProjectDetail,
    RuntimeCompany,
    RuntimeConnectorsInfo,
    RuntimeKnowledgeStates,
    RuntimeMember,
    RuntimeMemberProfile,
    RuntimeMembersResponse,
    RuntimeOwner,
    RuntimeProjectInfo,
    RuntimeProjectsInfo,
    User,
} from "common";

import { McpTool } from "../mcp/mcp-tool-decorator";
import { AgentLoopService } from "../services/agent-loop-service";
import { parseSkillRef } from "../services/agent-service";
import { ConnectorService } from "../services/connector-service";
import { KnowledgeService } from "../services/knowledge-service";
import { isMember, ProjectService, readsProject } from "../services/project-service";
import { UploadService } from "../services/upload-service";
import { Errors } from "../utils/errors";

//-- What an agent can look up about its company, as MCP tools (agent-mcp-controller): public information only, and
//-- only what the agent may read (the projects it reads, its own connectors). Read-only.
@Controller()
export class PlatformToolsController extends AbstractHttpController {
    constructor(
        protected readonly db: AbstractDbAdapter,
        private readonly loop: AgentLoopService,
        private readonly projectService: ProjectService,
        private readonly connectors: ConnectorService,
        private readonly uploadService: UploadService,
        private readonly knowledge: KnowledgeService,
    ) {
        super(db);
    }

    private async people(tenantId: string) {
        const [agents, projects] = await Promise.all([
            this.db.use(Agent).getRecords({ _eq: { tenantId } }, { projection: ["id", "name", "role", "status", "personality", "avatar", "skills"] }),
            this.db.use(Project).getRecords({ _eq: { tenantId } }, { projection: ["id", "name", "pmId", "engineerIds"] }),
        ]);
        const member = (agent: Pick<Agent, "id" | "name" | "role" | "status">): RuntimeMember => ({
            id: agent.id,
            name: agent.name,
            role: agent.role,
            status: agent.status,
            projects: projects.filter((project) => isMember(project, agent.id)).map((project) => ({ id: project.id, name: project.name, manages: project.pmId === agent.id })),
        });
        return { agents: agents.filter((agent) => agent.status !== AgentStatus.DELETED), member };
    }

    private info(detail: ProjectDetail): RuntimeProjectInfo {
        return {
            id: detail.id,
            name: detail.name,
            status: detail.status,
            ...(detail.goal && { goal: detail.goal }),
            ...(detail.pm && { pm: { id: detail.pm.id, name: detail.pm.name } }),
            engineers: detail.engineers.map((engineer) => ({ id: engineer.id, name: engineer.name })),
            askBeforeDeploy: detail.askBeforeDeploy,
            pmMayTestProduction: detail.pmMayTestProduction,
            connectors: detail.connectors.map((connector) => connector.name),
            ...(detail.lastActivityAt && { lastActivityAt: detail.lastActivityAt }),
        };
    }

    @Get("/agent-runtime/lookup/company")
    @McpTool({ name: "get_company" })
    @ApiDescription("Your company: its name and the owner's name (the owner is a person; every member is an AI agent).")
    @ApiResponse(RuntimeCompany)
    async company(@Raw() req: HttpRequest) {
        const { tenant } = await this.loop.caller(req);
        const owner = await this.db.use(User).getById(tenant.ownerId, { projection: ["displayName"] }).catch(() => undefined);
        const response: RuntimeCompany = { name: tenant.name, ...(owner?.displayName && { ownerName: owner.displayName }) };
        return ResponseBuilder.json(response).get();
    }

    @Get("/agent-runtime/lookup/owner")
    @McpTool({ name: "get_owner" })
    @ApiDescription("The company owner (the tenant's owner, a person): name and email addresses. Only a verified message from one of these emails is the owner.")
    @ApiResponse(RuntimeOwner)
    async owner(@Raw() req: HttpRequest) {
        const { tenant } = await this.loop.caller(req);
        const owner = await this.db.use(User).getById(tenant.ownerId, { projection: ["displayName", "email"] }).catch(() => undefined);
        const response: RuntimeOwner = { id: tenant.ownerId, ...(owner?.displayName && { name: owner.displayName }), emails: owner?.email ? [owner.email.trim().toLowerCase()] : [] };
        return ResponseBuilder.json(response).get();
    }

    @Get("/agent-runtime/lookup/members")
    @McpTool({ name: "list_members" })
    @ApiDescription("Every member of your company (the secretary, the PMs, the engineers): role, status and the projects each is on or manages.")
    @ApiResponse(RuntimeMembersResponse)
    async members(@Raw() req: HttpRequest) {
        const { tenant } = await this.loop.caller(req);
        const { agents, member } = await this.people(tenant.id);
        const response: RuntimeMembersResponse = { members: agents.map(member) };
        return ResponseBuilder.json(response).get();
    }

    @Get("/agent-runtime/lookup/members/:id")
    @McpTool({ name: "get_member" })
    @ApiDescription("One member's public profile, by id (from list_members): role, projects, personality, skills and avatar.")
    @ApiResponse(RuntimeMemberProfile)
    async member(@Raw() req: HttpRequest, @Params() { id }: IdParam) {
        const { tenant } = await this.loop.caller(req);
        const { agents, member } = await this.people(tenant.id);
        const agent = agents.find((item) => item.id === id);
        if (!agent) throw Errors.NOT_FOUND("No such member");
        const avatarUrl = agent.avatar ? await this.uploadService.publicUrl(agent.avatar) : undefined;
        const response: RuntimeMemberProfile = {
            ...member(agent),
            ...(agent.personality && { personality: agent.personality }),
            ...(avatarUrl && { avatarUrl }),
            skills: (agent.skills || []).map((ref) => parseSkillRef(ref).skillId),
        };
        return ResponseBuilder.json(response).get();
    }

    @Get("/agent-runtime/lookup/projects")
    @McpTool({ name: "list_projects" })
    @ApiDescription("The projects you read (yours; every project for the secretary): status, goal, PM, engineers, settings (whether its PM may test production) and the connectors each uses. Where each runs (environments, services, endpoints, how to test) is in the project memory.")
    @ApiResponse(RuntimeProjectsInfo)
    async projects(@Raw() req: HttpRequest) {
        const caller = await this.loop.caller(req);
        const { agent, tenant } = caller;
        //-- called for a project's work: that project only
        const work = await this.loop.workProject(req, caller);
        const mine = (await this.db.use(Project).getRecords({ _eq: { tenantId: tenant.id } }, { projection: ["id", "pmId", "engineerIds"] })).filter(
            (project) => readsProject(project, agent) && (!work || project.id === work),
        );
        const details = await Promise.all(mine.map((project) => this.projectService.getDetail(tenant.id, project.id, agent.id)));
        const response: RuntimeProjectsInfo = { projects: details.map((detail) => this.info(detail)) };
        return ResponseBuilder.json(response).get();
    }

    @Get("/agent-runtime/lookup/projects/:id")
    @McpTool({ name: "get_project" })
    @ApiDescription("One project you read, by id (from list_projects or list_members).")
    @ApiResponse(RuntimeProjectInfo)
    async project(@Raw() req: HttpRequest, @Params() { id }: IdParam) {
        const caller = await this.loop.caller(req);
        const { agent, tenant } = caller;
        const work = await this.loop.workProject(req, caller);
        if (work && work !== id) throw Errors.NOT_FOUND("Only the project you work on now");
        const project = await this.db.use(Project).getById(id, { projection: ["id", "tenantId", "pmId", "engineerIds"] }).catch(() => undefined);
        if (!project || project.tenantId !== tenant.id || !readsProject(project, agent)) throw Errors.NOT_FOUND("No such project among the ones you read");
        return ResponseBuilder.json(this.info(await this.projectService.getDetail(tenant.id, id, agent.id))).get();
    }

    @Get("/agent-runtime/lookup/knowledge")
    @McpTool({ name: "list_knowledge" })
    @ApiDescription(
        "The company's knowledge and the knowledge of the projects you read: each item's name, type (text or the file's), version, and where it is in its processing into shared memory (waiting for an agent that can process it, pending, processing, processed by whom and when, or failed with its reason).",
    )
    @ApiResponse(RuntimeKnowledgeStates)
    async knowledgeStates(@Raw() req: HttpRequest) {
        const caller = await this.loop.caller(req);
        const work = await this.loop.workProject(req, caller);
        return ResponseBuilder.json(await this.knowledge.statesFor(caller.tenant.id, caller.agent, work)).get();
    }

    @Get("/agent-runtime/lookup/connectors")
    @McpTool({ name: "list_connectors" })
    @ApiDescription("The connectors you may use (GitHub, Jira, Notion...): your access, whether you are connected, and your projects that use each.")
    @ApiResponse(RuntimeConnectorsInfo)
    async connectorList(@Raw() req: HttpRequest) {
        const { agent, tenant } = await this.loop.caller(req);
        const [offered, projects] = await Promise.all([
            this.connectors.offeredTo(tenant.id, agent),
            this.db.use(Project).getRecords({ _eq: { tenantId: tenant.id } }, { projection: ["id", "name"] }),
        ]);
        const response: RuntimeConnectorsInfo = {
            connectors: offered.map((connector) => ({
                id: connector.id,
                name: connector.name,
                kind: connector.kind,
                access: connector.access,
                ...(connector.connection && { connection: connector.connection }),
                projects: connector.projects.map((item) => projects.find((project) => project.id === item.projectId)?.name).filter((name): name is string => !!name),
            })),
        };
        return ResponseBuilder.json(response).get();
    }
}
