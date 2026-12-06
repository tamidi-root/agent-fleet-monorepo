import { randomBytes } from "node:crypto";

import { Emits } from "../helpers/realtime-emits";
import { IdParam } from "@clairejs/core";
import { AbstractDbAdapter, PropagationMode, Transactional } from "@clairejs/orm";
import { AbstractHttpController, ApiResponse, Body, Controller, Get, type HttpRequest, Params, Post, Queries, Raw, ResponseBuilder } from "@clairejs/server";

import { AgentKeyStatus, AgentPresence, ChatFileBody, ChatFileUpload, ChatFileUrl, ChatFileUrlBody, ChatHistoryQuery, ChatHistoryResponse, CHAT_FILE_MAX_BYTES, ChatReadBody, ChatUnreadResponse, RuntimeMessage, SendChatBody, RealtimeEventType } from "common";

import { AgentKeyService } from "../services/agent-key-service";
import { AgentLoopService } from "../services/agent-loop-service";
import { AgentSpaceService } from "../services/agent-space-service";
import { ChatReadService } from "../services/chat-read-service";
import { AgentWakeService } from "../services/realtime/agent-wake-service";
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
        private readonly reads: ChatReadService,
        private readonly wake: AgentWakeService,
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

    //-- the person has this chat open: read up to now (opened: it just opened, and the agent is told to get ready)
    @Post("/agent/:id/chat/read")
    @ApiResponse(ChatUnreadResponse)
    async read(@Raw() req: HttpRequest, @Params() { id }: IdParam, @Body() body: ChatReadBody) {
        const { user, tenant } = await this.tenantService.requireMember(req);
        await this.loop.requireChatAgent(tenant.id, id);
        return ResponseBuilder.json(await this.reads.read(tenant.id, user.id, id, body.opened === true)).get();
    }

    //-- online now (its wake socket is connected), and when its runtime last reported
    @Get("/agent/:id/presence")
    @ApiResponse(AgentPresence)
    async presence(@Raw() req: HttpRequest, @Params() { id }: IdParam) {
        const { tenant } = await this.tenantService.requireMember(req);
        const agent = await this.loop.requireChatAgent(tenant.id, id);
        const response: AgentPresence = { online: await this.wake.online(agent.id), ...(agent.runtimeSeenAt && { seenAt: agent.runtimeSeenAt }) };
        return ResponseBuilder.json(response).get();
    }

    @Get("/chat/unread")
    @ApiResponse(ChatUnreadResponse)
    async unread(@Raw() req: HttpRequest) {
        const { user, tenant } = await this.tenantService.requireMember(req);
        return ResponseBuilder.json(await this.reads.unread(tenant.id, user.id)).get();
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
