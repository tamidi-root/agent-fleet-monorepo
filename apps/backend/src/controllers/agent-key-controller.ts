import { IdParam } from "@clairejs/core";
import { AbstractDbAdapter, PropagationMode, Transactional } from "@clairejs/orm";
import { AbstractHttpController, ApiResponse, Body, Controller, Get, type HttpRequest, Params, Post, Raw, ResponseBuilder } from "@clairejs/server";

import { AgentKeyListResponse, EndorseAgentKeyBody, KeySyncBody, KeySyncResponse, KeySyncResult } from "common";

import { AgentKeyService } from "../services/agent-key-service";
import { KeySyncService } from "../services/key-sync-service";
import { TenantService } from "../services/tenant-service";

//-- The owner's browser keeps the company's keys in order (design/encryption-plan.md §2, §4): it endorses the agent
//-- keys fleet-host makes at Give computer, and adds wraps for the readers each envelope should have.
@Controller()
export class AgentKeyController extends AbstractHttpController {
    constructor(
        protected readonly db: AbstractDbAdapter,
        private readonly tenantService: TenantService,
        private readonly agentKeyService: AgentKeyService,
        private readonly keySyncService: KeySyncService,
    ) {
        super(db);
    }

    @Get("/agent-keys")
    @ApiResponse(AgentKeyListResponse)
    async listKeys(@Raw() req: HttpRequest) {
        const { tenant } = await this.tenantService.requireMember(req);
        const response: AgentKeyListResponse = { keys: await this.agentKeyService.list(tenant.id) };
        return ResponseBuilder.json(response).get();
    }

    @Post("/agent-keys/:id/endorse")
    @Transactional(PropagationMode.CREATE_NEW)
    @ApiResponse(AgentKeyListResponse)
    async endorse(@Raw() req: HttpRequest, @Params() { id }: IdParam, @Body() body: EndorseAgentKeyBody) {
        const { tenant } = await this.tenantService.requireMember(req);
        const tx = await this.getCurrentTransaction();
        await this.agentKeyService.endorse(tenant.id, id, body.endorsement, tx);
        const response: AgentKeyListResponse = { keys: await this.agentKeyService.list(tenant.id, undefined, tx) };
        return ResponseBuilder.json(response).get();
    }

    @Get("/key-sync")
    @ApiResponse(KeySyncResponse)
    async getKeySync(@Raw() req: HttpRequest) {
        const { tenant } = await this.tenantService.requireMember(req);
        return ResponseBuilder.json(await this.keySyncService.pending(tenant.id)).get();
    }

    @Post("/key-sync")
    @Transactional(PropagationMode.CREATE_NEW)
    @ApiResponse(KeySyncResult)
    async applyKeySync(@Raw() req: HttpRequest, @Body() body: KeySyncBody) {
        const { tenant } = await this.tenantService.requireMember(req);
        const tx = await this.getCurrentTransaction();
        const response: KeySyncResult = { updated: await this.keySyncService.apply(tenant.id, body.items, tx) };
        return ResponseBuilder.json(response).get();
    }
}
