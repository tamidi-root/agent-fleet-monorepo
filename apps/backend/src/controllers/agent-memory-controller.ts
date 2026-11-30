import { IdParam } from "@clairejs/core";
import { AbstractDbAdapter } from "@clairejs/orm";
import { AbstractHttpController, ApiResponse, Body, Controller, Get, type HttpRequest, Params, Post, Raw, ResponseBuilder } from "@clairejs/server";

import { Agent, AgentMemory, AgentStatus, MoveMemoryBody, type Tenant } from "common";

import { MemoryMoveService } from "../services/memory-move-service";
import { TenantService } from "../services/tenant-service";
import { Errors } from "../utils/errors";

//-- Agent → Memory tab (design/memory-settings-plan.md): the agent's own memory setting, and moving its memory to the
//-- company's default storage.
@Controller()
export class AgentMemoryController extends AbstractHttpController {
    constructor(
        protected readonly db: AbstractDbAdapter,
        private readonly tenantService: TenantService,
        private readonly moveService: MemoryMoveService,
    ) {
        super(db);
    }

    private async agentOf(req: HttpRequest, id: string) {
        const { user, tenant } = await this.tenantService.requireMember(req);
        const agent = await this.db.use(Agent).getOne({ _eq: { id, tenantId: tenant.id } });
        if (!agent || agent.status === AgentStatus.DELETED) {
            throw Errors.NOT_FOUND();
        }
        return { actor: { id: user.id, email: user.email || "" }, tenant, agent };
    }

    private async memoryOf(tenant: Tenant, agentId: string) {
        const agent = await this.db.use(Agent).getById(agentId);
        if (!agent) {
            throw Errors.NOT_FOUND();
        }
        return ResponseBuilder.json(await this.moveService.agentMemory(tenant, agent)).get();
    }

    //-- polled while the agent's memory moves
    @Get("/agent/:id/memory")
    @ApiResponse(AgentMemory)
    async getMemory(@Raw() req: HttpRequest, @Params() { id }: IdParam) {
        const { tenant, agent } = await this.agentOf(req, id);
        return ResponseBuilder.json(await this.moveService.agentMemory(tenant, agent)).get();
    }

    //-- copies the agent's memory to the company's default storage, then the agent uses it. Not one transaction: the
    //-- copy runs in short steps and continues in the job.
    @Post("/agent/:id/memory/move")
    @ApiResponse(AgentMemory)
    async move(@Raw() req: HttpRequest, @Params() { id }: IdParam, @Body() body: MoveMemoryBody) {
        const { actor, tenant, agent } = await this.agentOf(req, id);
        await this.moveService.start(tenant, agent, actor, !!body.deleteSource);
        return await this.memoryOf(tenant, agent.id);
    }

    @Post("/agent/:id/memory/move/retry")
    @ApiResponse(AgentMemory)
    async retry(@Raw() req: HttpRequest, @Params() { id }: IdParam) {
        const { tenant, agent } = await this.agentOf(req, id);
        await this.moveService.retry(agent);
        return await this.memoryOf(tenant, agent.id);
    }

    @Post("/agent/:id/memory/move/cancel")
    @ApiResponse(AgentMemory)
    async cancel(@Raw() req: HttpRequest, @Params() { id }: IdParam) {
        const { actor, tenant, agent } = await this.agentOf(req, id);
        await this.moveService.cancel(tenant, agent, actor);
        return await this.memoryOf(tenant, agent.id);
    }

    @Post("/agent/:id/memory/move/dismiss")
    @ApiResponse(AgentMemory)
    async dismiss(@Raw() req: HttpRequest, @Params() { id }: IdParam) {
        const { tenant, agent } = await this.agentOf(req, id);
        await this.moveService.dismiss(agent);
        return await this.memoryOf(tenant, agent.id);
    }
}
