import { AbstractHttpClient } from "@clairejs/client";
import { Register } from "@clairejs/core";

import { CheckDomainBody, CreateTenantBody, DomainCheckResult, TenantOverview, UpdateTenantBody } from "../dtos/tenant";
import { AddKeyLockerBody, TenantKeyInfo, TenantKeyResponse } from "../dtos/tenant-key";
import { UserCompany } from "../dtos/user";

//-- Company-scoped calls carry the selected company in the x-tenant-id header (set by the console's http client).
@Register()
export class TenantApi {
    constructor(private readonly http: AbstractHttpClient) {}

    async checkDomain(body: CheckDomainBody) {
        return await this.http.post<DomainCheckResult>("/tenant/check-domain", body);
    }

    async createTenant(body: CreateTenantBody) {
        return await this.http.post<UserCompany>("/tenant", body);
    }

    async getOverview() {
        return await this.http.get<TenantOverview>("/tenant/current");
    }

    async updateTenant(body: UpdateTenantBody) {
        return await this.http.put<TenantOverview>("/tenant/current", body);
    }

    async getKey() {
        return await this.http.get<TenantKeyResponse>("/tenant/key", {}, { noCache: true });
    }

    async setKey(body: TenantKeyInfo) {
        return await this.http.post<TenantKeyResponse>("/tenant/key", body);
    }

    async addKeyLocker(body: AddKeyLockerBody) {
        return await this.http.post<TenantKeyResponse>("/tenant/key/lockers", body);
    }
}
