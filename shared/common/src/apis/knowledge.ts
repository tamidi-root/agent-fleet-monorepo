import { AbstractHttpClient, stringifyQueries } from "@clairejs/client";
import { Register } from "@clairejs/core";

import { KnowledgeFileBody, KnowledgeFileUpload, KnowledgeListResponse, SaveKnowledgeBody } from "../dtos/knowledge";
import { ConsoleMemoryLayer } from "../dtos/memory-layer";

//-- Console → Knowledge: the company's and every project's knowledge.
@Register()
export class KnowledgeApi {
    constructor(private readonly http: AbstractHttpClient) {}

    async list() {
        return await this.http.get<KnowledgeListResponse>("/knowledge", {}, { noCache: true });
    }

    async add(body: SaveKnowledgeBody) {
        return await this.http.post<KnowledgeListResponse>("/knowledge", body);
    }

    async update(id: string, body: SaveKnowledgeBody) {
        return await this.http.put<KnowledgeListResponse>(`/knowledge/${id}`, body);
    }

    //-- a link to upload one encrypted file (refused over its type's limit)
    async fileUpload(body: KnowledgeFileBody) {
        return await this.http.post<KnowledgeFileUpload>("/knowledge/files", body);
    }

    //-- process an item again, unchanged
    async reprocess(id: string) {
        return await this.http.post<KnowledgeListResponse>(`/knowledge/${id}/reprocess`, {});
    }

    //-- the company's shared memory (no project), or a project's, to draw in the browser
    async memoryLayer(projectId?: string) {
        return await this.http.get<ConsoleMemoryLayer>(`/knowledge/memory?${stringifyQueries(projectId ? { projectId } : {})}`, {}, { noCache: true });
    }

    async remove(id: string) {
        return await this.http.delete<KnowledgeListResponse>(`/knowledge/${id}`);
    }
}
