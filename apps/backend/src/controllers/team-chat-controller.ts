import { randomBytes } from "node:crypto";

import { IdParam } from "@clairejs/core";
import { AbstractDbAdapter, PropagationMode, Transactional } from "@clairejs/orm";
import { AbstractHttpController, ApiResponse, Body, Controller, Get, type HttpRequest, Params, Post, Queries, Raw, ResponseBuilder } from "@clairejs/server";

import {
    CHAT_FILE_MAX_BYTES,
    CHAT_OBJECT_KEY,
    ChatFileUpload,
    ChatFileUrl,
    ChatHistoryQuery,
    RuntimeMessage,
    SendTeamChatBody,
    TeamChatFileBody,
    TeamChatFileUrlBody,
    TeamChatHistoryResponse,
    TeamChatUnreadResponse,
} from "common";

import { TeamChatService } from "../services/team-chat-service";
import { TenantService } from "../services/tenant-service";
import { Errors } from "../utils/errors";

//-- A project's team chat in the console's Focus Mode (design/focus-mode-plan.md §4): messages sealed in the browser for
//-- the agents on the chat and the tenant key, files encrypted in the browser. The platform relays and stores ciphertext.
@Controller()
export class TeamChatController extends AbstractHttpController {
    constructor(
        protected readonly db: AbstractDbAdapter,
        private readonly tenantService: TenantService,
        private readonly teamChat: TeamChatService,
    ) {
        super(db);
    }

    @Get("/project/:id/team-chat")
    @ApiResponse(TeamChatHistoryResponse)
    async history(@Raw() req: HttpRequest, @Params() { id }: IdParam, @Queries() query: ChatHistoryQuery) {
        const { tenant } = await this.tenantService.requireMember(req);
        return ResponseBuilder.json(await this.teamChat.history(tenant.id, id, query.before)).get();
    }

    @Post("/project/:id/team-chat")
    @Transactional(PropagationMode.CREATE_NEW)
    @ApiResponse(RuntimeMessage)
    async send(@Raw() req: HttpRequest, @Params() { id }: IdParam, @Body() body: SendTeamChatBody) {
        const { user, tenant } = await this.tenantService.requireMember(req);
        return ResponseBuilder.json(await this.teamChat.send(tenant.id, user.id, id, body, await this.getCurrentTransaction())).get();
    }

    @Post("/project/:id/team-chat/read")
    @ApiResponse(TeamChatUnreadResponse)
    async read(@Raw() req: HttpRequest, @Params() { id }: IdParam) {
        const { user, tenant } = await this.tenantService.requireMember(req);
        return ResponseBuilder.json(await this.teamChat.read(tenant.id, user.id, id)).get();
    }

    @Get("/team-chat/unread")
    @ApiResponse(TeamChatUnreadResponse)
    async unread(@Raw() req: HttpRequest) {
        const { user, tenant } = await this.tenantService.requireMember(req);
        return ResponseBuilder.json(await this.teamChat.unread(tenant.id, user.id)).get();
    }

    @Post("/project/:id/team-chat/files")
    @ApiResponse(ChatFileUpload)
    async uploadFile(@Raw() req: HttpRequest, @Params() { id }: IdParam, @Body() body: TeamChatFileBody) {
        const { tenant } = await this.tenantService.requireMember(req);
        if (body.size > CHAT_FILE_MAX_BYTES + 1024) throw Errors.BAD_USER_INPUT("Files are up to 20 MB");
        const objectKey = `chat/${randomBytes(18).toString("base64url")}`;
        const { url, expiresAt } = await this.teamChat.uploadLink(tenant, id, body.agentId, objectKey);
        const response: ChatFileUpload = { objectKey, url, expiresAt };
        return ResponseBuilder.json(response).get();
    }

    @Post("/project/:id/team-chat/file-url")
    @ApiResponse(ChatFileUrl)
    async fileUrl(@Raw() req: HttpRequest, @Params() { id }: IdParam, @Body() body: TeamChatFileUrlBody) {
        const { tenant } = await this.tenantService.requireMember(req);
        if (!CHAT_OBJECT_KEY.test(body.objectKey)) throw Errors.BAD_USER_INPUT("Not a chat file");
        const response: ChatFileUrl = await this.teamChat.fileLink(tenant, id, body.messageId, body.objectKey);
        return ResponseBuilder.json(response).get();
    }
}
