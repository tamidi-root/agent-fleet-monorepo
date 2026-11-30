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
import { AgentMemory, MoveMemoryBody } from "../dtos/memory";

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

    //-- finishes its work first if it is working; keeps its computer and projects
    async deactivateAgent(id: string) {
        return await this.http.post<AgentDetail>(`/agent/${id}/deactivate`, {});
    }

    async reactivateAgent(id: string) {
        return await this.http.post<AgentDetail>(`/agent/${id}/reactivate`, {});
    }

    //-- completes a wind-down (take back, deactivate) without waiting for the agent
    async finishWindDown(id: string) {
        return await this.http.post<AgentDetail>(`/agent/${id}/wind-down/finish`, {});
    }

    //-- only an agent that never worked nor received messages
    async deleteAgent(id: string) {
        return await this.http.delete<{ ok: boolean }>(`/agent/${id}`);
    }

    //-- Memory tab: the agent's own memory setting, and moving it to the company's default storage
    async getMemory(id: string) {
        return await this.http.get<AgentMemory>(`/agent/${id}/memory`, {}, { noCache: true });
    }

    async moveMemory(id: string, body: MoveMemoryBody) {
        return await this.http.post<AgentMemory>(`/agent/${id}/memory/move`, body);
    }

    async retryMemoryMove(id: string) {
        return await this.http.post<AgentMemory>(`/agent/${id}/memory/move/retry`, {});
    }

    async cancelMemoryMove(id: string) {
        return await this.http.post<AgentMemory>(`/agent/${id}/memory/move/cancel`, {});
    }

    //-- hides the finished move's notice for good
    async dismissMemoryMove(id: string) {
        return await this.http.post<AgentMemory>(`/agent/${id}/memory/move/dismiss`, {});
    }
}
