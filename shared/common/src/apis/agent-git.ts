import { AbstractHttpClient } from "@clairejs/client";
import { Register } from "@clairejs/core";

import { AgentGitKeyInfo, AgentGitKeyResponse, SetAgentGitKeyBody, UpdateAgentGitKeyBody } from "../dtos/agent-git-key";

//-- An agent's git access to the company's code hosts, on its page: its SSH key (engineers and PMs).
@Register()
export class AgentGitApi {
    constructor(private readonly http: AbstractHttpClient) {}

    async getGitKey(agentId: string) {
        return await this.http.get<AgentGitKeyResponse>(`/agent/${agentId}/git-key`, {}, { noCache: true });
    }

    async setGitKey(agentId: string, body: SetAgentGitKeyBody) {
        return await this.http.put<AgentGitKeyInfo>(`/agent/${agentId}/git-key`, body);
    }

    async updateGitKey(agentId: string, body: UpdateAgentGitKeyBody) {
        return await this.http.put<AgentGitKeyInfo>(`/agent/${agentId}/git-key/added`, body);
    }

    async removeGitKey(agentId: string) {
        return await this.http.delete<AgentGitKeyResponse>(`/agent/${agentId}/git-key`);
    }
}
