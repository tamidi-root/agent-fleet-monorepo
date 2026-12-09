import { IdParam } from "@clairejs/core";
import { AbstractDbAdapter, PropagationMode, Transactional } from "@clairejs/orm";
import { AbstractHttpController, ApiResponse, Body, Controller, Del, Get, type HttpRequest, Params, Post, Put, Raw, ResponseBuilder } from "@clairejs/server";

import { CreateAgentJobBody, RunAgentJobBody, SaveAgentJobStateBody, RunAgentJobResponse, RuntimeAgentJob, RuntimeAgentJobsResponse, UpdateAgentJobBody } from "common";

import { AgentJobService } from "../services/agent-job-service";
import { AgentLoopService } from "../services/agent-loop-service";

//-- An agent's jobs (docs/agent-jobs-plan.md): kept here, run by its computer. One agent session per call, its own jobs.
@Controller()
export class AgentJobController extends AbstractHttpController {
    constructor(
        protected readonly db: AbstractDbAdapter,
        private readonly loop: AgentLoopService,
        private readonly jobs: AgentJobService,
    ) {
        super(db);
    }

    @Get("/agent-runtime/jobs")
    @ApiResponse(RuntimeAgentJobsResponse)
    async list(@Raw() req: HttpRequest) {
        return ResponseBuilder.json(await this.jobs.list(await this.loop.caller(req))).get();
    }

    @Post("/agent-runtime/jobs")
    @Transactional(PropagationMode.CREATE_NEW)
    @ApiResponse(RuntimeAgentJob)
    async create(@Raw() req: HttpRequest, @Body() body: CreateAgentJobBody) {
        const caller = await this.loop.caller(req);
        return ResponseBuilder.json(await this.jobs.create(caller, body, await this.getCurrentTransaction())).get();
    }

    @Put("/agent-runtime/jobs/:id")
    @Transactional(PropagationMode.CREATE_NEW)
    @ApiResponse(RuntimeAgentJob)
    async update(@Raw() req: HttpRequest, @Params() { id }: IdParam, @Body() body: UpdateAgentJobBody) {
        const caller = await this.loop.caller(req);
        return ResponseBuilder.json(await this.jobs.update(caller, id, body, await this.getCurrentTransaction())).get();
    }

    //-- where a run stopped (reading mail), saved once the run succeeded
    @Put("/agent-runtime/jobs/:id/state")
    @Transactional(PropagationMode.CREATE_NEW)
    async saveState(@Raw() req: HttpRequest, @Params() { id }: IdParam, @Body() body: SaveAgentJobStateBody) {
        const caller = await this.loop.caller(req);
        await this.jobs.saveState(caller, id, body.state, await this.getCurrentTransaction());
        return ResponseBuilder.json({ success: true }).get();
    }

    @Del("/agent-runtime/jobs/:id")
    @Transactional(PropagationMode.CREATE_NEW)
    async remove(@Raw() req: HttpRequest, @Params() { id }: IdParam) {
        const caller = await this.loop.caller(req);
        await this.jobs.remove(caller, id, await this.getCurrentTransaction());
        return ResponseBuilder.json({ success: true }).get();
    }

    @Post("/agent-runtime/jobs/:id/run")
    @ApiResponse(RunAgentJobResponse)
    async run(@Raw() req: HttpRequest, @Params() { id }: IdParam, @Body() body: RunAgentJobBody) {
        const response: RunAgentJobResponse = { ran: await this.jobs.run(await this.loop.caller(req), id, body.slot) };
        return ResponseBuilder.json(response).get();
    }
}
