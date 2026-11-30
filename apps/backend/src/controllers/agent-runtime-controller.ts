import { IdParam } from "@clairejs/core";
import { AbstractDbAdapter } from "@clairejs/orm";
import { AbstractHttpController, ApiResponse, Body, Controller, Get, type HttpRequest, Params, Post, PublicAccess, Put, Raw, ResponseBuilder } from "@clairejs/server";

import {
    Agent,
    AgentMemoryConfig,
    AgentSessionResponse,
    AgentStatus,
    ManifestResponse,
    MEMORY_LIST_PREFIXES,
    MemoryMoveStatus,
    MEMORY_OBJECT_KEY,
    MemoryListBody,
    MemoryListResponse,
    MemoryObjectBody,
    MemoryUrlResponse,
    PutManifestBody,
    Tenant,
} from "common";

import { config } from "../config/config";
import { INTERNAL_EVENT_HEADER, INTERNAL_EVENT_KEY, MEMORY_STACK_EVENT_PATH } from "../helpers/internal-events";
import { MemoryMoveService } from "../services/memory-move-service";
import { MemoryService, type StackRequest } from "../services/memory-service";
import { MemoryStorageService } from "../services/memory-storage-service";
import { SessionService } from "../services/session-service";
import { Errors } from "../utils/errors";

const MAX_MANIFEST_NUMBER = 1e15;

//-- CloudFormation answers go to its presigned response bucket only: the topic takes reports from any account
const CFN_RESPONSE_HOST = /^cloudformation-custom-resource-response-[a-z0-9]+\.s3([.-][a-z0-9-]+)*\.amazonaws\.com(\.cn)?$/;

const isCfnResponseUrl = (value?: string) => {
    try {
        const url = new URL(value || "");
        return url.protocol === "https:" && CFN_RESPONSE_HOST.test(url.hostname);
    } catch {
        return false;
    }
};

//-- Agent-facing memory API (design/memory-settings-plan.md §4). Agents never hold storage credentials: every
//-- call is one agent's session, and every URL is for one object in that agent's own folder.
@Controller()
export class AgentRuntimeController extends AbstractHttpController {
    constructor(
        protected readonly db: AbstractDbAdapter,
        private readonly sessionService: SessionService,
        private readonly memoryService: MemoryService,
        private readonly storage: MemoryStorageService,
        private readonly moveService: MemoryMoveService,
    ) {
        super(db);
    }

    //-- fleet-host asks for a session for one agent on its computer and hands it to that agent's container only
    @Post("/host/agents/:id/session")
    @ApiResponse(AgentSessionResponse)
    async agentSession(@Raw() req: HttpRequest, @Params() { id }: IdParam) {
        const host = this.sessionService.getHostFromRequest(req);
        const agent = await this.db.use(Agent).getOne({ _eq: { id, tenantId: host.tenantId, computerId: host.computerId } }, { projection: ["id", "status"] });

        if (!agent || agent.status === AgentStatus.DELETED) {
            throw Errors.ACCESS_DENIED();
        }

        const response: AgentSessionResponse = await this.sessionService.generateAgentToken({ id: agent.id, tenantId: host.tenantId, computerId: host.computerId });
        return ResponseBuilder.json(response).get();
    }

    //-- the calling agent, still on the computer its session was issued for
    private async caller(req: HttpRequest) {
        const session = this.sessionService.getAgentFromRequest(req);
        const [agent, tenant] = await Promise.all([
            this.db.use(Agent).getOne({ _eq: { id: session.agentId, tenantId: session.tenantId } }, { projection: ["id", "status", "computerId"] }),
            this.db.use(Tenant).getById(session.tenantId),
        ]);

        if (!agent || agent.status === AgentStatus.DELETED || agent.computerId !== session.computerId || !tenant || tenant.suspended) {
            throw Errors.ACCESS_DENIED();
        }

        return { agent, tenant };
    }

    //-- writes pause while the storage is being switched (copying, or stopped by a failure): the agent keeps its ops
    //-- locally and flushes them once the new storage is active
    private async target(req: HttpRequest, options?: { write: boolean }) {
        const { agent, tenant } = await this.caller(req);
        const target = this.memoryService.targetOf(tenant);

        if (!target) {
            throw Errors.MEMORY_NOT_READY("The company has no working memory storage yet");
        }

        if (options?.write) {
            const move = await this.moveService.openMove(tenant.id);
            if (move && move.status !== MemoryMoveStatus.WAITING_FOR_AWS) {
                throw Errors.MEMORY_MOVING("Memory storage is being switched: keep the ops and flush them later");
            }
        }

        return { agent, tenant, target };
    }

    private objectKey(key: string) {
        if (!MEMORY_OBJECT_KEY.test(key)) {
            throw Errors.BAD_USER_INPUT("Memory objects are ops/<seq>.jsonl or snapshots/v<n>.json");
        }
        return key;
    }

    @Get("/agent-runtime/memory/config")
    @ApiResponse(AgentMemoryConfig)
    async memoryConfig(@Raw() req: HttpRequest) {
        const { tenant } = await this.caller(req);
        const response: AgentMemoryConfig = { ready: !!this.memoryService.targetOf(tenant), embedding: this.memoryService.embeddingOf(tenant) };
        return ResponseBuilder.json(response).get();
    }

    @Post("/agent-runtime/memory/upload-url")
    @ApiResponse(MemoryUrlResponse)
    async uploadUrl(@Raw() req: HttpRequest, @Body() body: MemoryObjectBody) {
        const { agent, target } = await this.target(req, { write: true });
        const response: MemoryUrlResponse = await this.storage.presign(target, agent.id, "PUT", this.objectKey(body.key));
        return ResponseBuilder.json(response).get();
    }

    @Post("/agent-runtime/memory/download-url")
    @ApiResponse(MemoryUrlResponse)
    async downloadUrl(@Raw() req: HttpRequest, @Body() body: MemoryObjectBody) {
        const { agent, target } = await this.target(req);
        const response: MemoryUrlResponse = await this.storage.presign(target, agent.id, "GET", this.objectKey(body.key));
        return ResponseBuilder.json(response).get();
    }

    @Post("/agent-runtime/memory/list")
    @ApiResponse(MemoryListResponse)
    async list(@Raw() req: HttpRequest, @Body() body: MemoryListBody) {
        const { agent, target } = await this.target(req);
        const prefix = MEMORY_LIST_PREFIXES.find((option) => option === body.prefix);

        if (!prefix || (body.after && !MEMORY_OBJECT_KEY.test(body.after))) {
            throw Errors.BAD_USER_INPUT("List ops/ or snapshots/, after one of their keys");
        }

        const response: MemoryListResponse = await this.storage.list(target, agent.id, prefix, body.after);
        return ResponseBuilder.json(response).get();
    }

    @Get("/agent-runtime/memory/manifest")
    @ApiResponse(ManifestResponse)
    async getManifest(@Raw() req: HttpRequest) {
        const { agent, target } = await this.target(req);
        const response: ManifestResponse = await this.storage.getManifest(target, agent.id);
        return ResponseBuilder.json(response).get();
    }

    //-- compare-and-swap on the manifest; the console's per-agent memory figures come from here
    @Put("/agent-runtime/memory/manifest")
    @ApiResponse(ManifestResponse)
    async putManifest(@Raw() req: HttpRequest, @Body() body: PutManifestBody) {
        const { agent, target } = await this.target(req, { write: true });
        const { manifest } = body;
        const counts = [manifest.version, manifest.opsAfter, manifest.nodes, manifest.bytes, manifest.embedDim];

        if (counts.some((value) => !Number.isInteger(value) || value < 0 || value > MAX_MANIFEST_NUMBER) || (manifest.snapshot && !MEMORY_OBJECT_KEY.test(manifest.snapshot))) {
            throw Errors.BAD_USER_INPUT("The manifest's counts are whole numbers and its snapshot a snapshots/v<n>.json key");
        }

        const etag = await this.storage.putManifest(target, agent.id, manifest, body.ifMatch);
        await this.db.use(Agent).updateById(agent.id, { memoryVersion: manifest.version, memoryNodes: manifest.nodes, memoryBytes: manifest.bytes, memorySyncedAt: Date.now() });

        const response: ManifestResponse = { manifest, etag };
        return ResponseBuilder.json(response).get();
    }

    //-- The quick-create stack's custom resource, delivered by SNS to this Lambda and mapped here by the Lambda
    //-- entry with a per-process key: no outside caller can reach it.
    @PublicAccess()
    @Post(MEMORY_STACK_EVENT_PATH)
    async memoryStackEvent(@Raw() req: HttpRequest) {
        const body = req.getBody<{ topicArn?: string; message?: string }>();

        if (req.headers[INTERNAL_EVENT_HEADER] !== INTERNAL_EVENT_KEY || !config.MEMORY_CONNECT_TOPIC_ARN || body.topicArn !== config.MEMORY_CONNECT_TOPIC_ARN) {
            throw Errors.ACCESS_DENIED();
        }

        const request = JSON.parse(body.message || "{}") as StackRequest;
        if (!isCfnResponseUrl(request.ResponseURL) || !request.RequestType) {
            throw Errors.BAD_USER_INPUT("Not a CloudFormation request");
        }

        await this.memoryService.handleStack(request);
        return ResponseBuilder.json({ ok: true }).get();
    }
}
