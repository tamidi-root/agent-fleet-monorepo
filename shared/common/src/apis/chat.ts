import { AbstractHttpClient, stringifyQueries } from "@clairejs/client";
import { Register } from "@clairejs/core";

import { RuntimeMessage } from "../dtos/agent-runtime";
import { AgentPresence, ChatFileBody, ChatFileUpload, ChatFileUrl, ChatFileUrlBody, type ChatHistoryQuery, ChatHistoryResponse, ChatReadBody, ChatUnreadResponse, SendChatBody } from "../dtos/chat";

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

    //-- the chat panel shows this agent's chat: its messages so far are read (opened: it just opened, the agent gets ready)
    async read(agentId: string, body: ChatReadBody = {}) {
        return await this.http.post<ChatUnreadResponse>(`/agent/${agentId}/chat/read`, body);
    }

    //-- the agents with unread messages for the signed-in person
    async unread() {
        return await this.http.get<ChatUnreadResponse>("/chat/unread", {}, { noCache: true });
    }

    //-- online now, or when its runtime was last seen
    async presence(agentId: string) {
        return await this.http.get<AgentPresence>(`/agent/${agentId}/presence`, {}, { noCache: true });
    }
}
