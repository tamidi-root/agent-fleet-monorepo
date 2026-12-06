import { AbstractHttpClient } from "@clairejs/client";
import { Register } from "@clairejs/core";

import { AgentGitKeyInfo, AgentGitKeyResponse, AgentIdentityListResponse, SetAgentGitKeyBody, SetAgentIdentityBody, UpdateAgentGitKeyBody } from "../dtos/agent-git-key";

//-- An agent's access to the company's code hosts, on its page: an engineer's SSH key, a PM's identities.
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

    async listIdentities(agentId: string) {
        return await this.http.get<AgentIdentityListResponse>(`/agent/${agentId}/identities`, {}, { noCache: true });
    }

    async setIdentity(agentId: string, connectorId: string, body: SetAgentIdentityBody) {
        return await this.http.put<AgentIdentityListResponse>(`/agent/${agentId}/identities/${connectorId}`, body);
    }

    async removeIdentity(agentId: string, connectorId: string) {
        return await this.http.delete<AgentIdentityListResponse>(`/agent/${agentId}/identities/${connectorId}`);
    }
}
