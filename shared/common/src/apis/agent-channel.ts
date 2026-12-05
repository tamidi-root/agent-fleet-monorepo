import { AbstractHttpClient } from "@clairejs/client";
import { Register } from "@clairejs/core";

import { AgentChannelInfo, AgentChannelListResponse, CreateAgentChannelBody, UpdateAgentChannelBody } from "../dtos/agent-channel";

//-- An agent's own Slack and Lark apps, on its page.
@Register()
export class AgentChannelApi {
    constructor(private readonly http: AbstractHttpClient) {}

    async listChannels(agentId: string) {
        return await this.http.get<AgentChannelListResponse>(`/agent/${agentId}/channels`, {}, { noCache: true });
    }

    async createChannel(agentId: string, body: CreateAgentChannelBody) {
        return await this.http.post<AgentChannelInfo>(`/agent/${agentId}/channels`, body);
    }

    async updateChannel(agentId: string, channelId: string, body: UpdateAgentChannelBody) {
        return await this.http.put<AgentChannelInfo>(`/agent/${agentId}/channels/${channelId}`, body);
    }

    async removeChannel(agentId: string, channelId: string) {
        return await this.http.delete<AgentChannelListResponse>(`/agent/${agentId}/channels/${channelId}`);
    }
}
