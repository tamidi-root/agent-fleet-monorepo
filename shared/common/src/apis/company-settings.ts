import { AbstractHttpClient } from "@clairejs/client";
import { Register } from "@clairejs/core";

import {
    AddComputerBody,
    AddComputerResponse,
    CompanySettings,
    ComputerList,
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

    async getSettings() {
        return await this.http.get<CompanySettings>("/company-settings", {}, { noCache: true });
    }

    async listComputers() {
        return await this.http.get<ComputerList>("/company-settings/computers", {}, { noCache: true });
    }

    //-- creates the computer (INVITED) and its single-use registration token, returned once. Errors are thrown
    //-- to the caller, which shows a taken name next to the field.
    async addComputer(body: AddComputerBody) {
        return await this.http.post<AddComputerResponse>("/company-settings/computers", body, {}, { noErrorHandling: true });
    }

    async cancelComputer(id: string) {
        return await this.http.post<ComputerList>(`/company-settings/computers/${id}/cancel`, {});
    }

    //-- refused while an agent uses the computer
    async removeComputer(id: string) {
        return await this.http.delete<ComputerList>(`/company-settings/computers/${id}`);
    }

    //-- a removed computer whose machine never confirmed its cleanup
    async forgetComputer(id: string) {
        return await this.http.post<ComputerList>(`/company-settings/computers/${id}/forget`, {});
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
