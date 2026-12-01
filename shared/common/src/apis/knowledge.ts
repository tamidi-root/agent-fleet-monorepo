import { AbstractHttpClient } from "@clairejs/client";
import { Register } from "@clairejs/core";

import { KnowledgeListResponse, SaveKnowledgeBody } from "../dtos/knowledge";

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

    async remove(id: string) {
        return await this.http.delete<KnowledgeListResponse>(`/knowledge/${id}`);
    }
}
