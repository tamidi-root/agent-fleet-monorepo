import { IdParam } from "@clairejs/core";
import { AbstractDbAdapter, PropagationMode, Transactional } from "@clairejs/orm";
import { AbstractHttpController, ApiResponse, Body, Controller, Get, type HttpRequest, Params, Put, Raw, ResponseBuilder } from "@clairejs/server";

import { ConnectorSignInStateBody, FinishConnectorRequestBody, RuntimeConnectorRequestsResponse, RuntimeOkResponse, SaveConnectorTokenBody, SaveConnectorTokenResponse } from "common";

import { AgentLoopService } from "../services/agent-loop-service";
import { ConnectorRequestService } from "../services/connector-request-service";

//-- The secretary keeps the company's connector sign-ins (docs/connector-sign-in-plan.md §2–§4): it takes the console's
//-- requests, saves the tokens it exchanged or refreshed, and marks a sign-in lost. One agent session per call; every
//-- call here is the secretary's alone. What it sends is sealed on its computer.
@Controller()
export class ConnectorRuntimeController extends AbstractHttpController {
    constructor(
        protected readonly db: AbstractDbAdapter,
        private readonly loop: AgentLoopService,
        private readonly requests: ConnectorRequestService,
    ) {
        super(db);
    }

    @Get("/agent-runtime/connector-requests")
    @ApiResponse(RuntimeConnectorRequestsResponse)
    async pending(@Raw() req: HttpRequest) {
        const response: RuntimeConnectorRequestsResponse = { requests: await this.requests.pending(await this.loop.caller(req)) };
        return ResponseBuilder.json(response).get();
    }

    @Put("/agent-runtime/connector-requests/:id")
    @Transactional(PropagationMode.CREATE_NEW)
    @ApiResponse(RuntimeOkResponse)
    async finish(@Raw() req: HttpRequest, @Params() { id }: IdParam, @Body() body: FinishConnectorRequestBody) {
        const caller = await this.loop.caller(req);
        await this.requests.finish(caller, id, body, await this.getCurrentTransaction());
        const response: RuntimeOkResponse = { ok: true };
        return ResponseBuilder.json(response).get();
    }

    @Put("/agent-runtime/connectors/:id/token")
    @Transactional(PropagationMode.CREATE_NEW)
    @ApiResponse(SaveConnectorTokenResponse)
    async saveToken(@Raw() req: HttpRequest, @Params() { id }: IdParam, @Body() body: SaveConnectorTokenBody) {
        const caller = await this.loop.caller(req);
        const response: SaveConnectorTokenResponse = { version: await this.requests.saveToken(caller, id, body, await this.getCurrentTransaction()) };
        return ResponseBuilder.json(response).get();
    }

    @Put("/agent-runtime/connectors/:id/sign-in-state")
    @Transactional(PropagationMode.CREATE_NEW)
    @ApiResponse(RuntimeOkResponse)
    async signInState(@Raw() req: HttpRequest, @Params() { id }: IdParam, @Body() body: ConnectorSignInStateBody) {
        const caller = await this.loop.caller(req);
        await this.requests.setSignInState(caller, id, body, await this.getCurrentTransaction());
        const response: RuntimeOkResponse = { ok: true };
        return ResponseBuilder.json(response).get();
    }
}
