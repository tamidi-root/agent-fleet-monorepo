import { IdParam } from "@clairejs/core";
import { AbstractDbAdapter, type ITransaction, PropagationMode, Transactional } from "@clairejs/orm";
import {
    AbstractHttpController,
    ApiResponse,
    Body,
    Controller,
    Del,
    Get,
    type HttpRequest,
    Params,
    Post,
    Put,
    Raw,
    ResponseBuilder,
} from "@clairejs/server";

import {
    ActivityObjectType,
    AddProjectMembersBody,
    ChannelStatus,
    CreateProjectBody,
    KnowledgeItem,
    KnowledgeItemBody,
    Project,
    ProjectAgentsResponse,
    ProjectChannel,
    ProjectChannelBody,
    ProjectChannelType,
    ProjectDetail,
    ProjectItemParams,
    ProjectListResponse,
    ProjectStatus,
    Role,
    UnassignProjectMemberBody,
    UpdateProjectBody,
    UpdateProjectSettingsBody,
    UpdateProjectStatusBody,
} from "common";

import { ActivityService } from "../services/activity-service";
import { clearable, isMember, ProjectService, withoutNulls } from "../services/project-service";
import { TenantService } from "../services/tenant-service";
import { Errors } from "../utils/errors";

const MAX_BUDGET_CENTS = 100_000_000;

const trimmed = (value?: string) => value?.trim() || undefined;

@Controller()
export class ProjectController extends AbstractHttpController {
    constructor(
        protected readonly db: AbstractDbAdapter,
        private readonly tenantService: TenantService,
        private readonly projectService: ProjectService,
        private readonly activityService: ActivityService,
    ) {
        super(db);
    }

    @Get("/projects")
    @ApiResponse(ProjectListResponse)
    async listProjects(@Raw() req: HttpRequest) {
        const { tenant } = await this.tenantService.requireMember(req);
        const response: ProjectListResponse = { projects: await this.projectService.listSummaries(tenant.id) };
        return ResponseBuilder.json(response).get();
    }

    //-- PMs and engineers for the team pickers and hand-over
    @Get("/project-agents")
    @ApiResponse(ProjectAgentsResponse)
    async listAgents(@Raw() req: HttpRequest) {
        const { tenant } = await this.tenantService.requireMember(req);
        const response: ProjectAgentsResponse = { agents: await this.projectService.listAgents(tenant.id) };
        return ResponseBuilder.json(response).get();
    }

    @Post("/project")
    @Transactional(PropagationMode.CREATE_NEW)
    @ApiResponse(ProjectDetail)
    async createProject(@Raw() req: HttpRequest, @Body() body: CreateProjectBody) {
        const { user, tenant } = await this.tenantService.requireMember(req);
        const tx = await this.getCurrentTransaction();
        const name = body.name.trim();

        if (!name) {
            throw Errors.BAD_USER_INPUT("Project name is required");
        }

        const [pm] = await this.projectService.requireAgents(tenant.id, body.pmId ? [body.pmId] : [], tx);
        const engineers = await this.projectService.requireAgents(tenant.id, body.engineerIds, tx);

        if ((pm && pm.role !== Role.PROJECT_MANAGER) || engineers.some((agent) => agent.role !== Role.ENGINEER)) {
            throw Errors.BAD_USER_INPUT("Pick a project manager and engineers");
        }

        const project = await this.db.use(Project, tx).createOne({
            tenantId: tenant.id,
            name,
            goal: trimmed(body.goal),
            status: ProjectStatus.ACTIVE,
            pmId: pm?.id,
            engineerIds: engineers.map((agent) => agent.id),
            spendCents: 0,
            askBeforeDeploy: false,
            twoReviewers: false,
            lastActivityAt: Date.now(),
        });

        await this.projectService.join(project, pm ? [pm, ...engineers] : engineers, tx);
        await this.activityService.log({ tenantId: tenant.id, verb: "created project", object: project.name, objectType: ActivityObjectType.PROJECT, objectId: project.id, actor: user.email, actorUserId: user.id, projectId: project.id }, tx);

        return ResponseBuilder.json(await this.projectService.getDetail(tenant.id, project.id, user.id, tx)).get();
    }

    @Get("/project/:id")
    @ApiResponse(ProjectDetail)
    async getProject(@Raw() req: HttpRequest, @Params() { id }: IdParam) {
        const { user, tenant } = await this.tenantService.requireMember(req);
        return ResponseBuilder.json(await this.projectService.getDetail(tenant.id, id, user.id)).get();
    }

    //-- name and description; the project id never changes
    @Put("/project/:id")
    @ApiResponse(ProjectDetail)
    async updateProject(@Raw() req: HttpRequest, @Params() { id }: IdParam, @Body() body: UpdateProjectBody) {
        const { user, tenant } = await this.tenantService.requireMember(req);
        const project = await this.projectService.requireProject(tenant.id, id);
        const name = body.name.trim();

        if (!name) {
            throw Errors.BAD_USER_INPUT("Project name is required");
        }

        await this.db.use(Project).updateById(project.id, clearable<Project>({ name, goal: trimmed(body.goal) ?? null }));
        return ResponseBuilder.json(await this.projectService.getDetail(tenant.id, id, user.id)).get();
    }

    @Put("/project/:id/settings")
    @ApiResponse(ProjectDetail)
    async updateSettings(@Raw() req: HttpRequest, @Params() { id }: IdParam, @Body() body: UpdateProjectSettingsBody) {
        const { user, tenant } = await this.tenantService.requireMember(req);
        const project = await this.projectService.requireProject(tenant.id, id);
        const budgetCents = Math.round(body.budgetCents);

        if (!Number.isFinite(budgetCents) || budgetCents < 0 || budgetCents > MAX_BUDGET_CENTS) {
            throw Errors.BAD_USER_INPUT("Enter a monthly budget in dollars");
        }

        await this.db.use(Project).updateById(
            project.id,
            clearable<Project>({ budgetCents: budgetCents || null, askBeforeDeploy: body.askBeforeDeploy, twoReviewers: body.twoReviewers }),
        );
        return ResponseBuilder.json(await this.projectService.getDetail(tenant.id, id, user.id)).get();
    }

    //-- Paused projects get no new work; nothing is removed. Resuming makes the project active.
    @Put("/project/:id/status")
    @Transactional(PropagationMode.CREATE_NEW)
    @ApiResponse(ProjectDetail)
    async updateStatus(@Raw() req: HttpRequest, @Params() { id }: IdParam, @Body() body: UpdateProjectStatusBody) {
        const { user, tenant } = await this.tenantService.requireMember(req);
        const tx = await this.getCurrentTransaction();
        const project = await this.projectService.requireProject(tenant.id, id, tx);
        const status = body.paused ? ProjectStatus.PAUSED : ProjectStatus.ACTIVE;

        if (project.status !== status) {
            await this.db.use(Project, tx).updateById(project.id, { status });
            await this.activityService.log(
                { tenantId: tenant.id, verb: body.paused ? "paused project" : "resumed project", object: project.name, objectType: ActivityObjectType.PROJECT, objectId: project.id, actor: user.email, actorUserId: user.id, projectId: project.id },
                tx,
            );
        }

        return ResponseBuilder.json(await this.projectService.getDetail(tenant.id, project.id, user.id, tx)).get();
    }

    //-- A project has one PM: a PM can be added only while the project has none.
    @Post("/project/:id/members")
    @Transactional(PropagationMode.CREATE_NEW)
    @ApiResponse(ProjectDetail)
    async addMembers(@Raw() req: HttpRequest, @Params() { id }: IdParam, @Body() body: AddProjectMembersBody) {
        const { user, tenant } = await this.tenantService.requireMember(req);
        const tx = await this.getCurrentTransaction();
        const project = await this.projectService.requireProject(tenant.id, id, tx);
        const agents = (await this.projectService.requireAgents(tenant.id, body.agentIds, tx)).filter((agent) => !isMember(project, agent.id));
        const pms = agents.filter((agent) => agent.role === Role.PROJECT_MANAGER);
        const engineers = agents.filter((agent) => agent.role === Role.ENGINEER);

        if (pms.length > 1 || (pms.length && project.pmId) || pms.length + engineers.length !== agents.length) {
            throw Errors.BAD_USER_INPUT("A project has one project manager");
        }

        if (!agents.length) {
            return ResponseBuilder.json(await this.projectService.getDetail(tenant.id, id, user.id, tx)).get();
        }

        const update = {
            pmId: pms[0]?.id ?? project.pmId,
            engineerIds: [...(project.engineerIds || []), ...engineers.map((agent) => agent.id)],
            lastActivityAt: Date.now(),
        };
        await this.db.use(Project, tx).updateById(project.id, update);
        await this.projectService.join({ ...project, ...update }, agents, tx);

        for (const agent of agents) {
            await this.activityService.log({ tenantId: tenant.id, verb: "assigned", object: `${agent.name} → ${project.name}`, objectType: ActivityObjectType.AGENT, objectId: agent.id, actor: user.email, actorUserId: user.id, projectId: project.id }, tx);
        }

        return ResponseBuilder.json(await this.projectService.getDetail(tenant.id, id, user.id, tx)).get();
    }

    //-- The agent leaves; a teammate of the same role takes over its pending work (and joins if needed).
    @Post("/project/:id/unassign")
    @Transactional(PropagationMode.CREATE_NEW)
    @ApiResponse(ProjectDetail)
    async unassign(@Raw() req: HttpRequest, @Params() { id }: IdParam, @Body() body: UnassignProjectMemberBody) {
        const { user, tenant } = await this.tenantService.requireMember(req);
        const tx = await this.getCurrentTransaction();
        const project = await this.projectService.requireProject(tenant.id, id, tx);

        if (!isMember(project, body.agentId)) {
            throw Errors.NOT_FOUND("Agent is not on this project");
        }

        if (body.handOverTo === body.agentId) {
            throw Errors.BAD_USER_INPUT("Pick a teammate");
        }

        const [[agent], [teammate]] = [
            await this.projectService.requireAgents(tenant.id, [body.agentId], tx, true),
            await this.projectService.requireAgents(tenant.id, [body.handOverTo], tx),
        ];

        if (teammate.role !== agent.role) {
            throw Errors.BAD_USER_INPUT(`Hand over to another ${agent.role === Role.PROJECT_MANAGER ? "project manager" : "engineer"}`);
        }

        const engineerIds = (project.engineerIds || []).filter((agentId) => agentId !== agent.id);
        const update =
            agent.role === Role.PROJECT_MANAGER
                ? { pmId: teammate.id, engineerIds, lastActivityAt: Date.now() }
                : { engineerIds: engineerIds.includes(teammate.id) ? engineerIds : [...engineerIds, teammate.id], lastActivityAt: Date.now() };

        await this.db.use(Project, tx).updateById(project.id, update);
        await this.projectService.leave(project, agent, tx);

        if (!isMember(project, teammate.id)) {
            await this.projectService.join({ ...project, ...update }, [teammate], tx);
        }

        await this.activityService.log(
            { tenantId: tenant.id, verb: "handed over", object: `${agent.name} → ${teammate.name} · ${project.name}`, objectType: ActivityObjectType.AGENT, objectId: agent.id, actor: user.email, actorUserId: user.id, projectId: project.id },
            tx,
        );

        return ResponseBuilder.json(await this.projectService.getDetail(tenant.id, id, user.id, tx)).get();
    }

    @Post("/project/:id/knowledge")
    @ApiResponse(ProjectDetail)
    async addKnowledge(@Raw() req: HttpRequest, @Params() { id }: IdParam, @Body() body: KnowledgeItemBody) {
        const { user, tenant } = await this.tenantService.requireMember(req);
        const project = await this.projectService.requireProject(tenant.id, id);
        const name = this.knowledgeName(body);

        await this.db.use(KnowledgeItem).createOne({ tenantId: tenant.id, projectId: project.id, kind: body.kind, name, detail: trimmed(body.detail), addedBy: user.id });
        return ResponseBuilder.json(await this.projectService.getDetail(tenant.id, id, user.id)).get();
    }

    @Put("/project/:id/knowledge/:itemId")
    @ApiResponse(ProjectDetail)
    async updateKnowledge(@Raw() req: HttpRequest, @Params() { id, itemId }: ProjectItemParams, @Body() body: KnowledgeItemBody) {
        const { user, tenant } = await this.tenantService.requireMember(req);
        const item = await this.requireItem(KnowledgeItem, tenant.id, id, itemId);
        const name = this.knowledgeName(body);

        await this.db.use(KnowledgeItem).updateById(item.id, clearable<KnowledgeItem>({ kind: body.kind, name, detail: trimmed(body.detail) ?? null }));
        return ResponseBuilder.json(await this.projectService.getDetail(tenant.id, id, user.id)).get();
    }

    @Del("/project/:id/knowledge/:itemId")
    @ApiResponse(ProjectDetail)
    async removeKnowledge(@Raw() req: HttpRequest, @Params() { id, itemId }: ProjectItemParams) {
        const { user, tenant } = await this.tenantService.requireMember(req);
        const item = await this.requireItem(KnowledgeItem, tenant.id, id, itemId);

        await this.db.use(KnowledgeItem).deleteById(item.id);
        return ResponseBuilder.json(await this.projectService.getDetail(tenant.id, id, user.id)).get();
    }

    //-- New channels are PENDING until the provider adapters connect them.
    @Post("/project/:id/channel")
    @Transactional(PropagationMode.CREATE_NEW)
    @ApiResponse(ProjectDetail)
    async addChannel(@Raw() req: HttpRequest, @Params() { id }: IdParam, @Body() body: ProjectChannelBody) {
        const { user, tenant } = await this.tenantService.requireMember(req);
        const tx = await this.getCurrentTransaction();
        const project = await this.projectService.requireProject(tenant.id, id, tx);

        await this.db.use(ProjectChannel, tx).createOne({ tenantId: tenant.id, projectId: project.id, status: ChannelStatus.PENDING, ...withoutNulls(this.channelFields(body)) });
        await this.syncRepo(project, tx);
        await this.activityService.log({ tenantId: tenant.id, verb: "added channel", object: `${body.target.trim()} · ${project.name}`, objectType: ActivityObjectType.PROJECT, objectId: project.id, actor: user.email, actorUserId: user.id, projectId: project.id }, tx);

        return ResponseBuilder.json(await this.projectService.getDetail(tenant.id, id, user.id, tx)).get();
    }

    @Put("/project/:id/channel/:itemId")
    @Transactional(PropagationMode.CREATE_NEW)
    @ApiResponse(ProjectDetail)
    async updateChannel(@Raw() req: HttpRequest, @Params() { id, itemId }: ProjectItemParams, @Body() body: ProjectChannelBody) {
        const { user, tenant } = await this.tenantService.requireMember(req);
        const tx = await this.getCurrentTransaction();
        const channel = await this.requireItem(ProjectChannel, tenant.id, id, itemId, tx);
        const project = await this.projectService.requireProject(tenant.id, id, tx);

        await this.db.use(ProjectChannel, tx).updateById(channel.id, clearable<ProjectChannel>(this.channelFields(body)));
        await this.syncRepo(project, tx);

        return ResponseBuilder.json(await this.projectService.getDetail(tenant.id, id, user.id, tx)).get();
    }

    @Del("/project/:id/channel/:itemId")
    @Transactional(PropagationMode.CREATE_NEW)
    @ApiResponse(ProjectDetail)
    async removeChannel(@Raw() req: HttpRequest, @Params() { id, itemId }: ProjectItemParams) {
        const { user, tenant } = await this.tenantService.requireMember(req);
        const tx = await this.getCurrentTransaction();
        const channel = await this.requireItem(ProjectChannel, tenant.id, id, itemId, tx);
        const project = await this.projectService.requireProject(tenant.id, id, tx);

        await this.db.use(ProjectChannel, tx).deleteById(channel.id);
        await this.syncRepo(project, tx);

        return ResponseBuilder.json(await this.projectService.getDetail(tenant.id, id, user.id, tx)).get();
    }

    private knowledgeName(body: KnowledgeItemBody) {
        const name = body.name.trim();

        if (!name) {
            throw Errors.BAD_USER_INPUT("Name is required");
        }

        return name;
    }

    private async requireItem<T extends KnowledgeItem | ProjectChannel>(
        model: new () => T,
        tenantId: string,
        projectId: string,
        itemId: string,
        tx?: ITransaction,
    ) {
        const project = await this.projectService.requireProject(tenantId, projectId, tx);
        const item = await this.db.use(model, tx).getById(itemId);

        if (!item || item.projectId !== project.id || item.tenantId !== tenantId) {
            throw Errors.NOT_FOUND();
        }

        return item;
    }

    //-- Only the fields of the chosen type are kept; the rest are cleared.
    private channelFields(body: ProjectChannelBody) {
        const target = body.target.trim();

        if (!target) {
            throw Errors.BAD_USER_INPUT(body.type === ProjectChannelType.SLACK ? "Channel is required" : body.type === ProjectChannelType.GOOGLE_CHAT ? "Space name is required" : "Repository is required");
        }

        const chat = body.type === ProjectChannelType.SLACK || body.type === ProjectChannelType.GOOGLE_CHAT;

        //-- body.accessToken (Azure DevOps personal access token) is deliberately dropped: secrets are never
        //-- stored in Mongo; they get their own encrypted store with the provider adapters.
        return {
            type: body.type,
            target,
            space: body.type === ProjectChannelType.GITHUB ? null : trimmed(body.space) ?? null,
            branch: body.type === ProjectChannelType.GITHUB ? trimmed(body.branch) || "main" : null,
            azureProject: body.type === ProjectChannelType.AZURE_DEVOPS ? trimmed(body.azureProject) ?? null : null,
            createIfMissing: body.type === ProjectChannelType.AZURE_DEVOPS ? null : !!body.createIfMissing,
            inviteAgents: chat ? !!body.inviteAgents : null,
            requireReview: body.type === ProjectChannelType.GITHUB ? !!body.requireReview : null,
            syncWorkItems: body.type === ProjectChannelType.AZURE_DEVOPS ? !!body.syncWorkItems : null,
        };
    }

    //-- Project.repo follows the project's GitHub channel.
    private async syncRepo(project: Project, tx: ITransaction) {
        const github = await this.db.use(ProjectChannel, tx).getOne({ _eq: { projectId: project.id, type: ProjectChannelType.GITHUB } }, { projection: ["target"] });
        await this.db.use(Project, tx).updateById(project.id, clearable<Project>({ repo: github?.target ?? null, lastActivityAt: Date.now() }));
    }
}
