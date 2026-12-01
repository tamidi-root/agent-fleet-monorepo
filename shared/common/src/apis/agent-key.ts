import { AbstractHttpClient } from "@clairejs/client";
import { Register } from "@clairejs/core";

import { AgentKeyListResponse, ComputerKeyListResponse, ComputerKeySecretBody, CreateAgentKeyBody, KeySyncBody, KeySyncResponse, KeySyncResult, PinComputerKeyBody } from "../dtos/agent-key";

//-- The key directory and key sync, run by the owner's browser (design/encryption-plan.md §2, §4).
@Register()
export class AgentKeyApi {
    constructor(private readonly http: AbstractHttpClient) {}

    async listKeys() {
        return await this.http.get<AgentKeyListResponse>("/agent-keys", {}, { noCache: true });
    }

    //-- an agent key made here for the agent's computer, endorsed and sealed to that computer
    async createKey(body: CreateAgentKeyBody) {
        return await this.http.post<AgentKeyListResponse>("/agent-keys", body);
    }

    async computerKeys() {
        return await this.http.get<ComputerKeyListResponse>("/computer-keys", {}, { noCache: true });
    }

    async setComputerSecret(computerId: string, body: ComputerKeySecretBody) {
        return await this.http.put<ComputerKeyListResponse>(`/computer-keys/${computerId}/secret`, body);
    }

    async pinComputerKey(computerId: string, body: PinComputerKeyBody) {
        return await this.http.post<ComputerKeyListResponse>(`/computer-keys/${computerId}/pin`, body);
    }

    async getKeySync() {
        return await this.http.get<KeySyncResponse>("/key-sync", {}, { noCache: true });
    }

    async applyKeySync(body: KeySyncBody) {
        return await this.http.post<KeySyncResult>("/key-sync", body);
    }
}
