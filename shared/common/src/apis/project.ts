import { AbstractHttpClient } from "@clairejs/client";
import { Register } from "@clairejs/core";

import {
    AddProjectMembersBody,
    CreateProjectBody,
    KnowledgeItemBody,
    ProjectAgentsResponse,
    ProjectChannelBody,
    ProjectDetail,
    ProjectListResponse,
    UnassignProjectMemberBody,
    UpdateProjectBody,
    UpdateProjectSettingsBody,
} from "../dtos/project";

//-- Projects of the selected company. `id` is the project id (slug).
@Register()
export class ProjectApi {
    constructor(private readonly http: AbstractHttpClient) {}

    async listProjects() {
        return await this.http.get<ProjectListResponse>("/projects", {}, { noCache: true });
    }

    async listAgents() {
        return await this.http.get<ProjectAgentsResponse>("/project-agents", {}, { noCache: true });
    }

    async createProject(body: CreateProjectBody) {
        return await this.http.post<ProjectDetail>("/project", body);
    }

    async getProject(id: string) {
        return await this.http.get<ProjectDetail>(`/project/${encodeURIComponent(id)}`, {}, { noCache: true });
    }

    async updateProject(id: string, body: UpdateProjectBody) {
        return await this.http.put<ProjectDetail>(`/project/${encodeURIComponent(id)}`, body);
    }

    async updateSettings(id: string, body: UpdateProjectSettingsBody) {
        return await this.http.put<ProjectDetail>(`/project/${encodeURIComponent(id)}/settings`, body);
    }

    async addMembers(id: string, body: AddProjectMembersBody) {
        return await this.http.post<ProjectDetail>(`/project/${encodeURIComponent(id)}/members`, body);
    }

    async unassignMember(id: string, body: UnassignProjectMemberBody) {
        return await this.http.post<ProjectDetail>(`/project/${encodeURIComponent(id)}/unassign`, body);
    }

    async addKnowledge(id: string, body: KnowledgeItemBody) {
        return await this.http.post<ProjectDetail>(`/project/${encodeURIComponent(id)}/knowledge`, body);
    }

    async updateKnowledge(id: string, itemId: string, body: KnowledgeItemBody) {
        return await this.http.put<ProjectDetail>(`/project/${encodeURIComponent(id)}/knowledge/${itemId}`, body);
    }

    async removeKnowledge(id: string, itemId: string) {
        return await this.http.delete<ProjectDetail>(`/project/${encodeURIComponent(id)}/knowledge/${itemId}`);
    }

    async addChannel(id: string, body: ProjectChannelBody) {
        return await this.http.post<ProjectDetail>(`/project/${encodeURIComponent(id)}/channel`, body);
    }

    async updateChannel(id: string, itemId: string, body: ProjectChannelBody) {
        return await this.http.put<ProjectDetail>(`/project/${encodeURIComponent(id)}/channel/${itemId}`, body);
    }

    async removeChannel(id: string, itemId: string) {
        return await this.http.delete<ProjectDetail>(`/project/${encodeURIComponent(id)}/channel/${itemId}`);
    }
}
