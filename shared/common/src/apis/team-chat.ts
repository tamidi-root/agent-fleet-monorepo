import { AbstractHttpClient, stringifyQueries } from "@clairejs/client";
import { Register } from "@clairejs/core";

import { RuntimeMessage } from "../dtos/agent-runtime";
import {
    ChatFileUpload,
    ChatFileUrl,
    type ChatHistoryQuery,
    SendTeamChatBody,
    TeamChatFileBody,
    TeamChatFileUrlBody,
    TeamChatHistoryResponse,
    TeamChatUnreadResponse,
} from "../dtos/chat";

//-- A project's team chat in Focus Mode (design/focus-mode-plan.md): sealed messages and encrypted files.
@Register()
export class TeamChatApi {
    constructor(private readonly http: AbstractHttpClient) {}

    async history(projectId: string, query: ChatHistoryQuery = {}) {
        const queries = query.before ? `?${stringifyQueries({ before: query.before })}` : "";
        return await this.http.get<TeamChatHistoryResponse>(`/project/${projectId}/team-chat${queries}`, {}, { noCache: true });
    }

    async send(projectId: string, body: SendTeamChatBody) {
        return await this.http.post<RuntimeMessage>(`/project/${projectId}/team-chat`, body);
    }

    async uploadFile(projectId: string, body: TeamChatFileBody) {
        return await this.http.post<ChatFileUpload>(`/project/${projectId}/team-chat/files`, body);
    }

    async fileUrl(projectId: string, body: TeamChatFileUrlBody) {
        return await this.http.post<ChatFileUrl>(`/project/${projectId}/team-chat/file-url`, body);
    }

    //-- the chat is in view: its messages so far are read
    async read(projectId: string) {
        return await this.http.post<TeamChatUnreadResponse>(`/project/${projectId}/team-chat/read`, {});
    }

    //-- the projects with unread team chat messages for the signed-in person
    async unread() {
        return await this.http.get<TeamChatUnreadResponse>("/team-chat/unread", {}, { noCache: true });
    }
}
