import { IdParam } from "@clairejs/core";
import { AbstractDbAdapter } from "@clairejs/orm";
import { AbstractHttpController, ApiResponse, Body, Controller, Get, type HttpRequest, Params, Post, Raw, ResponseBuilder } from "@clairejs/server";

import {
    Agent,
    AgentKeyStatus,
    AgentMemory,
    AgentMemoryObjects,
    AgentStatus,
    MEMORY_OBJECT_KEY,
    MemoryHandedOverBody,
    type MemoryListItem,
    MemoryUploadUrlsBody,
    MemoryUploadUrlsResponse,
    MoveMemoryBody,
    RealtimeEventType,
    type Tenant,
} from "common";

import { Emits } from "../helpers/realtime-emits";
import { clearable } from "../services/project-service";
import { AgentKeyService } from "../services/agent-key-service";
import { MemoryMoveService } from "../services/memory-move-service";
import { MemorySettingService } from "../services/memory-setting-service";
import { MemoryStorageService } from "../services/memory-storage-service";
import { TenantService } from "../services/tenant-service";
import { Errors } from "../utils/errors";

//-- op logs listed for the owner at most (compaction snapshots long before this many pile up)
const MAX_OPS_LISTED = 2000;
const LIST_PAGES = 10;
const OPS_KEY = /^ops\/(\d{1,12})\.jsonl$/;
const STATE_KEY = /^(ops\/\d{1,12}\.jsonl|snapshots\/v\d{1,9}\.json)$/;

//-- Agent → Memory tab (design/memory-settings-plan.md): the agent's own memory setting, moving its memory to the
//-- company's default storage, and its latest memory for the owner's browser (the memory graph, and the hand-over to the
//-- key of the agent's next computer, design/encryption-plan.md §4). The platform only hands out links: the content is
//-- sealed and opened in the browser.
@Controller()
export class AgentMemoryController extends AbstractHttpController {
    constructor(
        protected readonly db: AbstractDbAdapter,
        private readonly tenantService: TenantService,
        private readonly moveService: MemoryMoveService,
        private readonly settings: MemorySettingService,
        private readonly storage: MemoryStorageService,
        private readonly agentKeys: AgentKeyService,
    ) {
        super(db);
    }

    private async storageOf(tenant: Tenant, agent: Agent, options?: { write: boolean }) {
        const target = this.settings.targetOf(tenant, await this.settings.byId(agent.memorySettingId));
        if (!target) {
            throw Errors.MEMORY_NOT_READY("This agent has no working memory storage");
        }
        if (options?.write && (await this.moveService.openMove(agent.id))) {
            throw Errors.MEMORY_MOVING("This agent's memory is moving: hand it over once the move is done");
        }
        return target;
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

    //-- the latest snapshot and the op logs after it (all of them before the first snapshot), with links to read them
    @Get("/agent/:id/memory/objects")
    @ApiResponse(AgentMemoryObjects)
    async objects(@Raw() req: HttpRequest, @Params() { id }: IdParam) {
        const { tenant, agent } = await this.agentOf(req, id);
        const keys = await this.agentKeys.writersOf(tenant.id, agent.id);
        if (!agent.memorySyncedAt) {
            const empty: AgentMemoryObjects = { ops: [], truncated: false, keys };
            return ResponseBuilder.json(empty).get();
        }

        const target = await this.storageOf(tenant, agent);
        const { manifest } = await this.storage.getManifest(target, agent.id);
        const after = manifest?.snapshot ? manifest.opsAfter : 0;
        const listed: MemoryListItem[] = [];
        let more = false;
        for (let page = 0, start: string | undefined; page < LIST_PAGES; page++) {
            const result = await this.storage.list(target, agent.id, "ops/", start);
            listed.push(...result.items);
            more = result.truncated;
            if (!more || !result.items.length) break;
            start = result.items[result.items.length - 1].key;
        }
        const seqOf = (key: string) => Number(OPS_KEY.exec(key)?.[1] ?? -1);
        const ops = listed.filter((item) => seqOf(item.key) > after).sort((a, b) => seqOf(a.key) - seqOf(b.key));
        const shown = ops.slice(0, MAX_OPS_LISTED);
        const links = await this.storage.presignMany(target, agent.id, "GET", [...(manifest?.snapshot ? [manifest.snapshot] : []), ...shown.map((item) => item.key)]);
        const urlOf = (key: string) => links.find((link) => link.key === key)?.url || "";

        const response: AgentMemoryObjects = {
            ...(manifest && { manifest }),
            ...(manifest?.snapshot && { snapshot: { key: manifest.snapshot, url: urlOf(manifest.snapshot) } }),
            ops: shown.map((item) => ({ key: item.key, size: item.size, url: urlOf(item.key) })),
            truncated: more || ops.length > shown.length,
            keys,
        };
        return ResponseBuilder.json(response).get();
    }

    //-- links to put objects re-sealed for the agent's new key (the hand-over); the same keys, so nothing else changes
    @Post("/agent/:id/memory/upload-urls")
    @ApiResponse(MemoryUploadUrlsResponse)
    async uploadUrls(@Raw() req: HttpRequest, @Params() { id }: IdParam, @Body() body: MemoryUploadUrlsBody) {
        const { tenant, agent } = await this.agentOf(req, id);
        const wanted = [...new Set(body.keys || [])];
        if (!wanted.length || wanted.length > MAX_OPS_LISTED + 1 || wanted.some((key) => !STATE_KEY.test(key) || !MEMORY_OBJECT_KEY.test(key))) {
            throw Errors.BAD_USER_INPUT("Re-sealed objects are ops/<seq>.jsonl and snapshots/v<n>.json keys");
        }
        const target = await this.storageOf(tenant, agent, { write: true });
        const links = await this.storage.presignMany(target, agent.id, "PUT", wanted);
        const response: MemoryUploadUrlsResponse = { items: links.map((link) => ({ key: link.key, url: link.url })) };
        return ResponseBuilder.json(response).get();
    }

    //-- every object of the agent's memory now opens with its current key: the agent's restore goes on
    @Post("/agent/:id/memory/handed-over")
    @Emits([RealtimeEventType.MEMORY], { agent: true })
    @ApiResponse(AgentMemory)
    async handedOver(@Raw() req: HttpRequest, @Params() { id }: IdParam, @Body() body: MemoryHandedOverBody) {
        const { tenant, agent } = await this.agentOf(req, id);
        const active = (await this.agentKeys.list(tenant.id, [AgentKeyStatus.ACTIVE])).find((key) => key.agentId === agent.id);
        if (!active || active.keyId !== body.keyId) {
            throw Errors.BAD_USER_INPUT("That isn't this agent's current key");
        }
        await this.db.use(Agent).updateById(agent.id, clearable<Agent>({ memoryKeyId: body.keyId }));
        return await this.memoryOf(tenant, agent.id);
    }

    //-- copies the agent's memory to the company's default storage, then the agent uses it. Not one transaction: the
    //-- copy runs in short steps and continues in the job.
    @Post("/agent/:id/memory/move")
    @Emits([RealtimeEventType.MEMORY], { agent: true })
    @ApiResponse(AgentMemory)
    async move(@Raw() req: HttpRequest, @Params() { id }: IdParam, @Body() body: MoveMemoryBody) {
        const { actor, tenant, agent } = await this.agentOf(req, id);
        await this.moveService.start(tenant, agent, actor, !!body.deleteSource);
        return await this.memoryOf(tenant, agent.id);
    }

    @Post("/agent/:id/memory/move/retry")
    @Emits([RealtimeEventType.MEMORY], { agent: true })
    @ApiResponse(AgentMemory)
    async retry(@Raw() req: HttpRequest, @Params() { id }: IdParam) {
        const { tenant, agent } = await this.agentOf(req, id);
        await this.moveService.retry(agent);
        return await this.memoryOf(tenant, agent.id);
    }

    @Post("/agent/:id/memory/move/cancel")
    @Emits([RealtimeEventType.MEMORY], { agent: true })
    @ApiResponse(AgentMemory)
    async cancel(@Raw() req: HttpRequest, @Params() { id }: IdParam) {
        const { actor, tenant, agent } = await this.agentOf(req, id);
        await this.moveService.cancel(tenant, agent, actor);
        return await this.memoryOf(tenant, agent.id);
    }

    @Post("/agent/:id/memory/move/dismiss")
    @Emits([RealtimeEventType.MEMORY], { agent: true })
    @ApiResponse(AgentMemory)
    async dismiss(@Raw() req: HttpRequest, @Params() { id }: IdParam) {
        const { tenant, agent } = await this.agentOf(req, id);
        await this.moveService.dismiss(agent);
        return await this.memoryOf(tenant, agent.id);
    }
}
