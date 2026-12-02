import { AbstractHttpClient, stringifyQueries } from "@clairejs/client";
import { Register } from "@clairejs/core";

import { RuntimeMessage } from "../dtos/agent-runtime";
import { ChatFileBody, ChatFileUpload, ChatFileUrl, ChatFileUrlBody, type ChatHistoryQuery, ChatHistoryResponse, SendChatBody } from "../dtos/chat";

//-- The console's chat with one agent: sealed messages and encrypted files.
@Register()
export class ChatApi {
    constructor(private readonly http: AbstractHttpClient) {}

    async history(agentId: string, query: ChatHistoryQuery = {}) {
        //-- read again on every live event: never from the client's cache
        const queries = query.before ? `?${stringifyQueries({ before: query.before })}` : "";
        return await this.http.get<ChatHistoryResponse>(`/agent/${agentId}/chat${queries}`, {}, { noCache: true });
    }

    async send(agentId: string, body: SendChatBody) {
        return await this.http.post<RuntimeMessage>(`/agent/${agentId}/chat`, body);
    }

    async uploadFile(agentId: string, body: ChatFileBody) {
        return await this.http.post<ChatFileUpload>(`/agent/${agentId}/chat/files`, body);
    }

    async fileUrl(agentId: string, body: ChatFileUrlBody) {
        return await this.http.post<ChatFileUrl>(`/agent/${agentId}/chat/file-url`, body);
    }
}
