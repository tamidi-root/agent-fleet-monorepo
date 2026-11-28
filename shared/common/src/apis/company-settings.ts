import { AbstractHttpClient } from "@clairejs/client";
import { Register } from "@clairejs/core";

import {
    CompanySettings,
    ComputerList,
    RegistrationToken,
    SaveAiProviderBody,
    SaveBudgetBody,
    SaveMemoryBody,
    SettingsAi,
    SettingsMemory,
} from "../dtos/company-settings";
import { AiProviderType } from "../models/ai-provider";

@Register()
export class CompanySettingsApi {
    constructor(private readonly http: AbstractHttpClient) {}

    //-- generates the registration token on first view; the full token is then in the response once
    async getSettings() {
        return await this.http.get<CompanySettings>("/company-settings", {}, { noCache: true });
    }

    async listComputers() {
        return await this.http.get<ComputerList>("/company-settings/computers", {}, { noCache: true });
    }

    async rotateToken() {
        return await this.http.post<RegistrationToken>("/company-settings/registration-token", {});
    }

    async saveProvider(type: AiProviderType, body: SaveAiProviderBody) {
        return await this.http.put<SettingsAi>(`/company-settings/ai-providers/${type}`, body);
    }

    async removeProvider(type: AiProviderType) {
        return await this.http.delete<SettingsAi>(`/company-settings/ai-providers/${type}`);
    }

    async saveBudget(body: SaveBudgetBody) {
        return await this.http.put<SettingsAi>("/company-settings/budget", body);
    }

    async saveMemory(body: SaveMemoryBody) {
        return await this.http.put<SettingsMemory>("/company-settings/memory", body);
    }
}
