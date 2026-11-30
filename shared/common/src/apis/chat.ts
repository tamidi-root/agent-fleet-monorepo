import { AbstractHttpClient } from "@clairejs/client";
import { Register } from "@clairejs/core";

import { RuntimeMessage } from "../dtos/agent-runtime";
import { ChatFileBody, ChatFileUpload, ChatFileUrl, ChatFileUrlBody, ChatHistoryResponse, SendChatBody } from "../dtos/chat";

//-- The console's chat with one agent: sealed messages and encrypted files.
@Register()
export class ChatApi {
    constructor(private readonly http: AbstractHttpClient) {}

    async history(agentId: string) {
        //-- polled while the chat is open: never from the client's cache
        return await this.http.get<ChatHistoryResponse>(`/agent/${agentId}/chat`, {}, { noCache: true });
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
