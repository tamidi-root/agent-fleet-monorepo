import { IdParam } from "@clairejs/core";
import { AbstractDbAdapter, PropagationMode, Transactional } from "@clairejs/orm";
import { AbstractHttpController, ApiResponse, Body, Controller, Del, Get, type HttpRequest, Params, Post, Put, Queries, Raw, ResponseBuilder } from "@clairejs/server";

import { ConsoleMemoryLayer, ConsoleMemoryLayerQuery, KnowledgeFileBody, KnowledgeFileUpload, KnowledgeListResponse, SaveKnowledgeBody } from "common";

import { KnowledgeService } from "../services/knowledge-service";
import { MemoryLayerService } from "../services/memory-layer-service";
import { TenantService } from "../services/tenant-service";
import { SignalsConfig } from "../helpers/realtime-emits";

//-- Console → Knowledge: the company's knowledge (every agent reads it) and each project's (its members and the
//-- secretary). Content is sealed in the browser; the platform keeps who added and changed what, and when.
@Controller()
export class KnowledgeController extends AbstractHttpController {
    constructor(
        protected readonly db: AbstractDbAdapter,
        private readonly tenantService: TenantService,
        private readonly knowledge: KnowledgeService,
        private readonly layers: MemoryLayerService,
    ) {
        super(db);
    }

    @Get("/knowledge")
    @ApiResponse(KnowledgeListResponse)
    async list(@Raw() req: HttpRequest) {
        const { tenant } = await this.tenantService.requireMember(req);
        return ResponseBuilder.json(await this.knowledge.list(tenant.id)).get();
    }

    @Post("/knowledge")
    @SignalsConfig("tenant")
    @Transactional(PropagationMode.CREATE_NEW)
    @ApiResponse(KnowledgeListResponse)
    async add(@Raw() req: HttpRequest, @Body() body: SaveKnowledgeBody) {
        const { user, tenant } = await this.tenantService.requireMember(req);
        const tx = await this.getCurrentTransaction();
        await this.knowledge.save(tenant.id, user.id, body, undefined, tx);
        return ResponseBuilder.json(await this.knowledge.list(tenant.id, tx)).get();
    }

    //-- the company's shared memory, or a project's, drawn in the browser (the knowledge graph)
    @Get("/knowledge/memory")
    @ApiResponse(ConsoleMemoryLayer)
    async memory(@Raw() req: HttpRequest, @Queries() query: ConsoleMemoryLayerQuery) {
        const { tenant } = await this.tenantService.requireMember(req);
        const response: ConsoleMemoryLayer = await this.layers.forConsole(tenant, query.projectId || undefined);
        return ResponseBuilder.json(response).get();
    }

    //-- a link to upload one file, encrypted in the browser; refused over its type's limit
    @Post("/knowledge/files")
    @ApiResponse(KnowledgeFileUpload)
    async fileUpload(@Raw() req: HttpRequest, @Body() body: KnowledgeFileBody) {
        const { tenant } = await this.tenantService.requireMember(req);
        const response: KnowledgeFileUpload = await this.knowledge.fileUpload(tenant, body);
        return ResponseBuilder.json(response).get();
    }

    //-- process an unchanged item again
    @Post("/knowledge/:id/reprocess")
    @SignalsConfig("tenant")
    @Transactional(PropagationMode.CREATE_NEW)
    @ApiResponse(KnowledgeListResponse)
    async reprocess(@Raw() req: HttpRequest, @Params() { id }: IdParam) {
        const { tenant } = await this.tenantService.requireMember(req);
        const tx = await this.getCurrentTransaction();
        await this.knowledge.reprocess(tenant.id, id, tx);
        return ResponseBuilder.json(await this.knowledge.list(tenant.id, tx)).get();
    }

    @Put("/knowledge/:id")
    @SignalsConfig("tenant")
    @Transactional(PropagationMode.CREATE_NEW)
    @ApiResponse(KnowledgeListResponse)
    async update(@Raw() req: HttpRequest, @Params() { id }: IdParam, @Body() body: SaveKnowledgeBody) {
        const { user, tenant } = await this.tenantService.requireMember(req);
        const tx = await this.getCurrentTransaction();
        await this.knowledge.save(tenant.id, user.id, body, id, tx);
        return ResponseBuilder.json(await this.knowledge.list(tenant.id, tx)).get();
    }

    @Del("/knowledge/:id")
    @SignalsConfig("tenant")
    @Transactional(PropagationMode.CREATE_NEW)
    @ApiResponse(KnowledgeListResponse)
    async remove(@Raw() req: HttpRequest, @Params() { id }: IdParam) {
        const { tenant } = await this.tenantService.requireMember(req);
        const tx = await this.getCurrentTransaction();
        await this.knowledge.remove(tenant.id, id, tx);
        return ResponseBuilder.json(await this.knowledge.list(tenant.id, tx)).get();
    }
}
