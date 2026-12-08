import { IdParam } from "@clairejs/core";
import { AbstractDbAdapter, PropagationMode, Transactional } from "@clairejs/orm";
import { AbstractHttpController, ApiResponse, Body, Controller, Get, type HttpRequest, Params, Post, Queries, Raw, ResponseBuilder } from "@clairejs/server";

import { GiveTaskBody, ProjectTasksQuery, ReviewTaskBody, RuntimeTask, Task, TaskDetailResponse, TaskFileUrl, TaskFileUrlBody, TaskListResponse, TaskPage, TaskPageQuery } from "common";

import { AgentLoopService } from "../services/agent-loop-service";
import { TenantService } from "../services/tenant-service";
import { Errors } from "../utils/errors";

//-- Tasks in the console (design/task-loop-plan.md §9): the owner gives work to the secretary or a PM and reviews what
//-- comes back; anyone in the company sees a project's tasks. Content is sealed in the browser; the platform keeps the
//-- structure.
@Controller()
export class TaskController extends AbstractHttpController {
    constructor(
        protected readonly db: AbstractDbAdapter,
        private readonly tenantService: TenantService,
        private readonly loop: AgentLoopService,
    ) {
        super(db);
    }

    //-- a project's tasks, for its board
    @Get("/project/:id/tasks")
    @ApiResponse(TaskListResponse)
    async ofProject(@Raw() req: HttpRequest, @Params() { id }: IdParam, @Queries() query: ProjectTasksQuery) {
        const { tenant } = await this.tenantService.requireMember(req);
        const response: TaskListResponse = { tasks: await this.loop.tasksOfProject(tenant.id, id, query.tag, query.since) };
        return ResponseBuilder.json(response).get();
    }

    //-- the company's tasks, or one project's, a page at a time
    @Get("/tasks")
    @ApiResponse(TaskPage)
    async list(@Raw() req: HttpRequest, @Queries() query: TaskPageQuery) {
        const { tenant } = await this.tenantService.requireMember(req);
        return ResponseBuilder.json(await this.loop.taskPage(tenant.id, query.projectId, Number(query.page) || 1)).get();
    }

    @Get("/task/:id")
    @ApiResponse(TaskDetailResponse)
    async detail(@Raw() req: HttpRequest, @Params() { id }: IdParam) {
        const { tenant } = await this.tenantService.requireMember(req);
        const response: TaskDetailResponse = await this.loop.detail(tenant.id, id);
        return ResponseBuilder.json(response).get();
    }

    //-- a file a hand-in points to (encrypted; the key is in the sealed hand-in, opened in the browser)
    @Post("/task/:id/file-url")
    @ApiResponse(TaskFileUrl)
    async fileUrl(@Raw() req: HttpRequest, @Params() { id }: IdParam, @Body() body: TaskFileUrlBody) {
        const { tenant } = await this.tenantService.requireMember(req);
        const response: TaskFileUrl = await this.loop.taskFileUrl(tenant, id, body.objectKey);
        return ResponseBuilder.json(response).get();
    }

    @Post("/task")
    @Transactional(PropagationMode.CREATE_NEW)
    @ApiResponse(RuntimeTask)
    async give(@Raw() req: HttpRequest, @Body() body: GiveTaskBody) {
        const { user, tenant } = await this.tenantService.requireMember(req);
        if (user.id !== tenant.ownerId) throw Errors.ACCESS_DENIED("The company owner gives work");
        return ResponseBuilder.json(await this.loop.giveFromOwner(tenant, user.id, body, await this.getCurrentTransaction())).get();
    }

    //-- the owner reviews work it gave (in the console, or in chat where an agent recorded it)
    @Post("/task/:id/review")
    @Transactional(PropagationMode.CREATE_NEW)
    @ApiResponse(RuntimeTask)
    async review(@Raw() req: HttpRequest, @Params() { id }: IdParam, @Body() body: ReviewTaskBody) {
        const { user, tenant } = await this.tenantService.requireMember(req);
        const tx = await this.getCurrentTransaction();
        const task = await this.db.use(Task, tx).getById(id).catch(() => undefined);
        if (!task || task.tenantId !== tenant.id) throw Errors.NOT_FOUND("Task not found");
        if (!task.createdByUserId || user.id !== tenant.ownerId) throw Errors.ACCESS_DENIED("Only the task's giver reviews it");
        return ResponseBuilder.json(await this.loop.review(task, { byUserId: user.id }, body.review, undefined, tx)).get();
    }

    //-- the tenant owner gives a task stopped at the spending cap another attempt
    @Post("/task/:id/continue")
    @Transactional(PropagationMode.CREATE_NEW)
    @ApiResponse(RuntimeTask)
    async continueCapped(@Raw() req: HttpRequest, @Params() { id }: IdParam) {
        const { user, tenant } = await this.tenantService.requireMember(req);
        if (user.id !== tenant.ownerId) throw Errors.ACCESS_DENIED("The company owner continues a task");
        const tx = await this.getCurrentTransaction();
        const task = await this.db.use(Task, tx).getById(id).catch(() => undefined);
        if (!task || task.tenantId !== tenant.id) throw Errors.NOT_FOUND("Task not found");
        return ResponseBuilder.json(await this.loop.continueCapped(task, tx)).get();
    }
}
