import { randomBytes } from "node:crypto";

import { Emits } from "../helpers/realtime-emits";
import { IdParam } from "@clairejs/core";
import { AbstractDbAdapter, PropagationMode, Transactional } from "@clairejs/orm";
import { AbstractHttpController, ApiResponse, Body, Controller, Get, type HttpRequest, Params, Post, Queries, Raw, ResponseBuilder } from "@clairejs/server";

import { AgentKeyStatus, ChatFileBody, ChatFileUpload, ChatFileUrl, ChatFileUrlBody, ChatHistoryQuery, ChatHistoryResponse, CHAT_FILE_MAX_BYTES, RuntimeMessage, SendChatBody, RealtimeEventType } from "common";

import { AgentKeyService } from "../services/agent-key-service";
import { AgentLoopService } from "../services/agent-loop-service";
import { AgentSpaceService } from "../services/agent-space-service";
import { TenantService } from "../services/tenant-service";
import { Errors } from "../utils/errors";

const CHAT_OBJECT_KEY = /^chat\/[A-Za-z0-9_-]{16,40}$/;

//-- The owner's chat with an agent in the console (design/agent-runtime-plan.md §9): messages are sealed in the browser
//-- for the agent and the tenant key; files are encrypted in the browser and go straight to the agent's folder in the
//-- company's storage with presigned URLs. The platform relays and stores ciphertext only.
@Controller()
export class ChatController extends AbstractHttpController {
    constructor(
        protected readonly db: AbstractDbAdapter,
        private readonly tenantService: TenantService,
        private readonly loop: AgentLoopService,
        private readonly agentKeys: AgentKeyService,
        private readonly space: AgentSpaceService,
    ) {
        super(db);
    }

    @Get("/agent/:id/chat")
    @ApiResponse(ChatHistoryResponse)
    async history(@Raw() req: HttpRequest, @Params() { id }: IdParam, @Queries() query: ChatHistoryQuery) {
        const { tenant } = await this.tenantService.requireMember(req);
        const [page, keys] = await Promise.all([this.loop.chatHistory(tenant.id, id, query.before), this.agentKeys.list(tenant.id, [AgentKeyStatus.ACTIVE])]);
        const response: ChatHistoryResponse = { ...page, keys: keys.filter((key) => key.agentId === id) };
        return ResponseBuilder.json(response).get();
    }

    @Post("/agent/:id/chat")
    @Emits([RealtimeEventType.CHAT], { agent: true })
    @Transactional(PropagationMode.CREATE_NEW)
    @ApiResponse(RuntimeMessage)
    async send(@Raw() req: HttpRequest, @Params() { id }: IdParam, @Body() body: SendChatBody) {
        const { user, tenant } = await this.tenantService.requireMember(req);
        return ResponseBuilder.json(await this.loop.sendFromOwner(tenant.id, user.id, id, body, await this.getCurrentTransaction())).get();
    }

    @Post("/agent/:id/chat/files")
    @ApiResponse(ChatFileUpload)
    async uploadFile(@Raw() req: HttpRequest, @Params() { id }: IdParam, @Body() body: ChatFileBody) {
        const { tenant } = await this.tenantService.requireMember(req);
        if (body.size > CHAT_FILE_MAX_BYTES + 1024) throw Errors.BAD_USER_INPUT("Files are up to 20 MB");
        const objectKey = `chat/${randomBytes(18).toString("base64url")}`;
        const { url, expiresAt } = await this.space.link(tenant, await this.loop.requireChatAgent(tenant.id, id), objectKey, "write");
        const response: ChatFileUpload = { objectKey, url, expiresAt };
        return ResponseBuilder.json(response).get();
    }

    @Post("/agent/:id/chat/file-url")
    @ApiResponse(ChatFileUrl)
    async fileUrl(@Raw() req: HttpRequest, @Params() { id }: IdParam, @Body() body: ChatFileUrlBody) {
        const { tenant } = await this.tenantService.requireMember(req);
        if (!CHAT_OBJECT_KEY.test(body.objectKey)) throw Errors.BAD_USER_INPUT("Not a chat file");
        const response: ChatFileUrl = await this.space.link(tenant, await this.loop.requireChatAgent(tenant.id, id), body.objectKey, "read");
        return ResponseBuilder.json(response).get();
    }
}
