import { IdParam } from "@clairejs/core";
import { Emits, SignalsConfig } from "../helpers/realtime-emits";
import { AbstractDbAdapter, PropagationMode, Transactional } from "@clairejs/orm";
import { AbstractHttpController, ApiResponse, Body, Controller, Get, type HttpRequest, Params, Post, Put, Raw, ResponseBuilder } from "@clairejs/server";

import {
    AgentKeyListResponse,
    ComputerKeyListResponse,
    ComputerKeySecretBody,
    CreateAgentKeyBody,
    KeySyncBody,
    KeySyncResponse,
    KeySyncResult,
    PinComputerKeyBody,
    RealtimeEventType,
} from "common";

import { AgentKeyService } from "../services/agent-key-service";
import { KeySyncService } from "../services/key-sync-service";
import { TenantService } from "../services/tenant-service";

//-- The owner's browser keeps the company's keys in order (design/encryption-plan.md §2, §4, §10): it pins each
//-- computer's key with the secret from its registration command, makes each agent's key for its computer (endorsed,
//-- and sealed to the computer), and adds wraps for the readers each envelope should have.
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

    @Post("/agent-keys")
    @SignalsConfig("tenant")
    @Emits([RealtimeEventType.KEY_SYNC])
    @Transactional(PropagationMode.CREATE_NEW)
    @ApiResponse(AgentKeyListResponse)
    async createKey(@Raw() req: HttpRequest, @Body() body: CreateAgentKeyBody) {
        const { tenant } = await this.tenantService.requireMember(req);
        const tx = await this.getCurrentTransaction();
        await this.agentKeyService.createKey(tenant.id, body, tx);
        const response: AgentKeyListResponse = { keys: await this.agentKeyService.list(tenant.id, undefined, tx) };
        return ResponseBuilder.json(response).get();
    }

    @Get("/computer-keys")
    @ApiResponse(ComputerKeyListResponse)
    async computerKeys(@Raw() req: HttpRequest) {
        const { tenant } = await this.tenantService.requireMember(req);
        const response: ComputerKeyListResponse = { computers: await this.agentKeyService.computerKeys(tenant.id) };
        return ResponseBuilder.json(response).get();
    }

    @Put("/computer-keys/:id/secret")
    @Transactional(PropagationMode.CREATE_NEW)
    @ApiResponse(ComputerKeyListResponse)
    async setComputerSecret(@Raw() req: HttpRequest, @Params() { id }: IdParam, @Body() body: ComputerKeySecretBody) {
        const { tenant } = await this.tenantService.requireMember(req);
        const tx = await this.getCurrentTransaction();
        await this.agentKeyService.setComputerSecret(tenant.id, id, body.secret, tx);
        const response: ComputerKeyListResponse = { computers: await this.agentKeyService.computerKeys(tenant.id, tx) };
        return ResponseBuilder.json(response).get();
    }

    @Post("/computer-keys/:id/pin")
    @SignalsConfig("tenant")
    @Emits([RealtimeEventType.KEY_SYNC, RealtimeEventType.COMPUTERS])
    @Transactional(PropagationMode.CREATE_NEW)
    @ApiResponse(ComputerKeyListResponse)
    async pinComputerKey(@Raw() req: HttpRequest, @Params() { id }: IdParam, @Body() body: PinComputerKeyBody) {
        const { tenant } = await this.tenantService.requireMember(req);
        const tx = await this.getCurrentTransaction();
        await this.agentKeyService.pinComputerKey(tenant.id, id, body.endorsement, tx);
        const response: ComputerKeyListResponse = { computers: await this.agentKeyService.computerKeys(tenant.id, tx) };
        return ResponseBuilder.json(response).get();
    }

    @Get("/key-sync")
    @ApiResponse(KeySyncResponse)
    async getKeySync(@Raw() req: HttpRequest) {
        const { tenant } = await this.tenantService.requireMember(req);
        return ResponseBuilder.json(await this.keySyncService.pending(tenant.id)).get();
    }

    @Post("/key-sync")
    @SignalsConfig("tenant")
    @Transactional(PropagationMode.CREATE_NEW)
    @ApiResponse(KeySyncResult)
    async applyKeySync(@Raw() req: HttpRequest, @Body() body: KeySyncBody) {
        const { tenant } = await this.tenantService.requireMember(req);
        const tx = await this.getCurrentTransaction();
        const response: KeySyncResult = { updated: await this.keySyncService.apply(tenant.id, body.items, tx) };
        return ResponseBuilder.json(response).get();
    }
}
