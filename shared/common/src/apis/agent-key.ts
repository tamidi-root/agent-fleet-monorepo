import { AbstractHttpClient } from "@clairejs/client";
import { Register } from "@clairejs/core";

import { AgentKeyListResponse, EndorseAgentKeyBody, KeySyncBody, KeySyncResponse, KeySyncResult } from "../dtos/agent-key";

//-- The key directory and key sync, run by the owner's browser (design/encryption-plan.md §2, §4).
@Register()
export class AgentKeyApi {
    constructor(private readonly http: AbstractHttpClient) {}

    async listKeys() {
        return await this.http.get<AgentKeyListResponse>("/agent-keys", {}, { noCache: true });
    }

    async endorse(id: string, body: EndorseAgentKeyBody) {
        return await this.http.post<AgentKeyListResponse>(`/agent-keys/${id}/endorse`, body);
    }

    async getKeySync() {
        return await this.http.get<KeySyncResponse>("/key-sync", {}, { noCache: true });
    }

    async applyKeySync(body: KeySyncBody) {
        return await this.http.post<KeySyncResult>("/key-sync", body);
    }
}
