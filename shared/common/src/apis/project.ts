import { AbstractHttpClient } from "@clairejs/client";
import { Register } from "@clairejs/core";

import {
    AddProjectMembersBody,
    CreateProjectBody,
    KnowledgeItemBody,
    ProjectAgentsResponse,
    ProjectDetail,
    ProjectListResponse,
    UnassignProjectMemberBody,
    UpdateProjectBody,
    UpdateProjectSettingsBody,
    UpdateProjectStatusBody,
} from "../dtos/project";
import { ProjectConnectorBody, UpdateProjectConnectorBody } from "../dtos/connector";

//-- Projects of the selected company. `id` is the project id.
@Register()
export class ProjectApi {
    constructor(private readonly http: AbstractHttpClient) {}

    async listProjects() {
        return await this.http.get<ProjectListResponse>("/projects");
    }

    async listAgents() {
        return await this.http.get<ProjectAgentsResponse>("/project-agents");
    }

    async createProject(body: CreateProjectBody) {
        return await this.http.post<ProjectDetail>("/project", body);
    }

    async getProject(id: string) {
        return await this.http.get<ProjectDetail>(`/project/${encodeURIComponent(id)}`);
    }

    async updateProject(id: string, body: UpdateProjectBody) {
        return await this.http.put<ProjectDetail>(`/project/${encodeURIComponent(id)}`, body);
    }

    async updateSettings(id: string, body: UpdateProjectSettingsBody) {
        return await this.http.put<ProjectDetail>(`/project/${encodeURIComponent(id)}/settings`, body);
    }

    async updateStatus(id: string, body: UpdateProjectStatusBody) {
        return await this.http.put<ProjectDetail>(`/project/${encodeURIComponent(id)}/status`, body);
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

    //-- a connector the project uses, with the project's settings for it (sealed in the browser)
    async addConnector(id: string, body: ProjectConnectorBody) {
        return await this.http.post<ProjectDetail>(`/project/${encodeURIComponent(id)}/connector`, body);
    }

    async updateConnector(id: string, itemId: string, body: UpdateProjectConnectorBody) {
        return await this.http.put<ProjectDetail>(`/project/${encodeURIComponent(id)}/connector/${itemId}`, body);
    }

    async removeConnector(id: string, itemId: string) {
        return await this.http.delete<ProjectDetail>(`/project/${encodeURIComponent(id)}/connector/${itemId}`);
    }
}
