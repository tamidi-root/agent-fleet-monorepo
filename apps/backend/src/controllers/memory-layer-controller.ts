import { AbstractDbAdapter, PropagationMode, Transactional } from "@clairejs/orm";
import { AbstractHttpController, ApiResponse, Body, Controller, Get, type HttpRequest, Post, Put, Raw, ResponseBuilder } from "@clairejs/server";

import {
    MemoryLayerKeyBody,
    MemoryLayerOpsBody,
    MemoryLayerOpsResponse,
    MemoryLayerSnapshotBody,
    MemoryLayerSnapshotUrlBody,
    MemoryLayerUrlsBody,
    MemoryLayerUrlsResponse,
    MemoryUrlResponse,
    RuntimeMemoryLayersResponse,
} from "common";

import { AgentLoopService } from "../services/agent-loop-service";
import { MemoryLayerService } from "../services/memory-layer-service";

//-- Shared memory layers (docs/shared-memory-plan.md), for agents: the layers each reads, and the ops its writers add.
//-- One agent session per call; what the layers hold is encrypted on the computers, never read here.
@Controller()
export class MemoryLayerController extends AbstractHttpController {
    constructor(
        protected readonly db: AbstractDbAdapter,
        private readonly loop: AgentLoopService,
        private readonly layers: MemoryLayerService,
    ) {
        super(db);
    }

    @Get("/agent-runtime/memory-layers")
    @ApiResponse(RuntimeMemoryLayersResponse)
    async list(@Raw() req: HttpRequest) {
        return ResponseBuilder.json(await this.layers.forAgent(await this.loop.caller(req))).get();
    }

    @Put("/agent-runtime/memory-layers/key")
    @Transactional(PropagationMode.CREATE_NEW)
    @ApiResponse(MemoryLayerKeyBody)
    async setKey(@Raw() req: HttpRequest, @Body() body: MemoryLayerKeyBody) {
        const caller = await this.loop.caller(req);
        const key = await this.layers.setKey(caller, body.projectId, body.key, await this.getCurrentTransaction());
        const response: MemoryLayerKeyBody = { ...(body.projectId && { projectId: body.projectId }), key };
        return ResponseBuilder.json(response).get();
    }

    @Post("/agent-runtime/memory-layers/ops")
    @ApiResponse(MemoryLayerOpsResponse)
    async append(@Raw() req: HttpRequest, @Body() body: MemoryLayerOpsBody) {
        const response: MemoryLayerOpsResponse = { seq: await this.layers.append(await this.loop.caller(req), body.projectId, body.data) };
        return ResponseBuilder.json(response).get();
    }

    @Post("/agent-runtime/memory-layers/download-urls")
    @ApiResponse(MemoryLayerUrlsResponse)
    async downloadUrls(@Raw() req: HttpRequest, @Body() body: MemoryLayerUrlsBody) {
        const response: MemoryLayerUrlsResponse = { urls: await this.layers.downloadUrls(await this.loop.caller(req), body.projectId, body.keys) };
        return ResponseBuilder.json(response).get();
    }

    @Post("/agent-runtime/memory-layers/snapshot-url")
    @ApiResponse(MemoryUrlResponse)
    async snapshotUrl(@Raw() req: HttpRequest, @Body() body: MemoryLayerSnapshotUrlBody) {
        const response: MemoryUrlResponse = await this.layers.snapshotUrl(await this.loop.caller(req), body.projectId, body.version);
        return ResponseBuilder.json(response).get();
    }

    @Put("/agent-runtime/memory-layers/snapshot")
    @Transactional(PropagationMode.CREATE_NEW)
    @ApiResponse(MemoryLayerSnapshotBody)
    async snapshotDone(@Raw() req: HttpRequest, @Body() body: MemoryLayerSnapshotBody) {
        const caller = await this.loop.caller(req);
        await this.layers.snapshotDone(caller, body.projectId, body.version, body.seq, await this.getCurrentTransaction());
        return ResponseBuilder.json(body).get();
    }
}
