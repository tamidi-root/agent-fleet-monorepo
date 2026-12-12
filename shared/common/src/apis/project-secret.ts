import { AbstractHttpClient } from "@clairejs/client";
import { Register } from "@clairejs/core";

import { ProjectSecretInfo, ProjectSecretListResponse, SaveProjectSecretBody } from "../dtos/project-secret";

//-- A project's secrets, on its Secrets tab (the tenant owner): `id` is the project, `secretId` the secret.
@Register()
export class ProjectSecretApi {
    constructor(private readonly http: AbstractHttpClient) {}

    async list(id: string) {
        return await this.http.get<ProjectSecretListResponse>(`/project/${id}/secrets`, {}, { noCache: true });
    }

    async add(id: string, body: SaveProjectSecretBody) {
        return await this.http.post<ProjectSecretInfo>(`/project/${id}/secrets`, body);
    }

    async update(id: string, secretId: string, body: SaveProjectSecretBody) {
        return await this.http.put<ProjectSecretInfo>(`/project/${id}/secrets/${secretId}`, body);
    }

    async remove(id: string, secretId: string) {
        return await this.http.delete<ProjectSecretListResponse>(`/project/${id}/secrets/${secretId}`);
    }
}
