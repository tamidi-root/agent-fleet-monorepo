import { AbstractHttpClient } from "@clairejs/client";
import { Register } from "@clairejs/core";

import {
    AgentDetail,
    AssignComputerBody,
    ComputerOptions,
    HireAgentBody,
    HireAgentResponse,
    HireCatalog,
    TeamList,
    UpdateAgentBody,
} from "../dtos/agent";

//-- The selected company's team: hiring, the list, an agent's detail and its computer.
@Register()
export class AgentApi {
    constructor(private readonly http: AbstractHttpClient) {}

    async getCatalog() {
        return await this.http.get<HireCatalog>("/agent-catalog", {}, { noCache: true });
    }

    async getComputers() {
        return await this.http.get<ComputerOptions>("/agent-computers", {}, { noCache: true });
    }

    async listAgents() {
        return await this.http.get<TeamList>("/agent", {}, { noCache: true });
    }

    async hireAgent(body: HireAgentBody) {
        return await this.http.post<HireAgentResponse>("/agent", body);
    }

    async getAgent(id: string) {
        return await this.http.get<AgentDetail>(`/agent/${id}`, {}, { noCache: true });
    }

    async updateAgent(id: string, body: UpdateAgentBody) {
        return await this.http.put<AgentDetail>(`/agent/${id}`, body);
    }

    async assignComputer(id: string, body: AssignComputerBody) {
        return await this.http.put<AgentDetail>(`/agent/${id}/computer`, body);
    }

    async takeBackComputer(id: string) {
        return await this.http.delete<AgentDetail>(`/agent/${id}/computer`);
    }

    async archiveAgent(id: string) {
        return await this.http.post<AgentDetail>(`/agent/${id}/archive`, {});
    }
}
