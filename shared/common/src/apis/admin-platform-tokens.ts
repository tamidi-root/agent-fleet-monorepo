import { AbstractHttpClient } from "@clairejs/client";
import { Register } from "@clairejs/core";

import { AddPlatformModelBody, PlatformTokensSettings, SavePlatformMarkupBody } from "../dtos/platform-tokens-admin";

//-- Platform admin, Settings → Platform tokens: the markup (LiteLLM's cost margin) and the catalog
@Register()
export class AdminPlatformTokensApi {
    constructor(private readonly http: AbstractHttpClient) {}

    async get() {
        return await this.http.get<PlatformTokensSettings>("/admin/platform-tokens", {}, { noCache: true });
    }

    async saveMarkup(body: SavePlatformMarkupBody) {
        return await this.http.put<PlatformTokensSettings>("/admin/platform-tokens", body);
    }

    async addModel(body: AddPlatformModelBody) {
        return await this.http.post<PlatformTokensSettings>("/admin/platform-models", body);
    }

    async removeModel(model: string) {
        return await this.http.delete<PlatformTokensSettings>(`/admin/platform-models/${encodeURIComponent(model)}`);
    }
}
