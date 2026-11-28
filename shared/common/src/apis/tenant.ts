import { AbstractHttpClient } from "@clairejs/client";
import { Register } from "@clairejs/core";

import { CheckDomainBody, CreateTenantBody, DomainCheckResult, TenantOverview, UpdateTenantBody } from "../dtos/tenant";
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
        return await this.http.get<TenantOverview>("/tenant/current", {}, { noCache: true });
    }

    async updateTenant(body: UpdateTenantBody) {
        return await this.http.put<TenantOverview>("/tenant/current", body);
    }
}
