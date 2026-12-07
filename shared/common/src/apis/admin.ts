import { AbstractHttpClient, stringifyQueries } from "@clairejs/client";
import { Register } from "@clairejs/core";

import { SuccessResponse } from "../dtos/common";
import { AdminBillDetail, AdminBillList } from "../dtos/admin-bill";
import { AdminPaymentList, AdminPaymentStatus, AdminPaymentType } from "../dtos/admin-payment";
import {
    AdminOverview,
    AdminRoleSkills,
    SaveSkillPackBody,
    AdminSettings,
    AdminSkillCatalog,
    AdminSkillDetail,
    AdminSkillVersionDetail,
    AdminTenantDetail,
    AdminTenantList,
    AdminVersionRef,
    CreateSkillBody,
    SaveSkillVersionBody,
    SuspendTenantBody,
    UpdateAdminSettingsBody,
    UpdateSkillBody,
    UpdateTenantLimitsBody,
} from "../dtos/admin";
import { Role } from "../roles";

//-- Platform admin calls; the admin session carries no company.
@Register()
export class AdminApi {
    constructor(private readonly http: AbstractHttpClient) {}

    async getOverview() {
        return await this.http.get<AdminOverview>("/admin/overview", {}, { noCache: true });
    }

    async listTenants() {
        return await this.http.get<AdminTenantList>("/admin/tenants", {}, { noCache: true });
    }

    async getTenant(id: string) {
        return await this.http.get<AdminTenantDetail>(`/admin/tenants/${id}`, {}, { noCache: true });
    }

    async updateTenantLimits(id: string, body: UpdateTenantLimitsBody) {
        return await this.http.put<AdminTenantDetail>(`/admin/tenants/${id}/limits`, body);
    }

    async setTenantSuspended(id: string, body: SuspendTenantBody) {
        return await this.http.put<AdminTenantDetail>(`/admin/tenants/${id}/suspension`, body);
    }

    //-- a transfer the payment service didn't match to the bill (wrong memo or amount)
    async markBillPaid(id: string, billId: string) {
        return await this.http.post<AdminTenantDetail>(`/admin/tenants/${id}/bills/${billId}/mark-paid`, {});
    }

    //-- Billing page: newest period first, optionally one company's
    async listBills(page: number, tenantId?: string) {
        return await this.http.get<AdminBillList>(`/admin/bills?${stringifyQueries({ page, tenantId })}`, {}, { noCache: true });
    }

    async getBill(billId: string) {
        return await this.http.get<AdminBillDetail>(`/admin/bills/${billId}`, {}, { noCache: true });
    }

    async markPaidBill(billId: string) {
        return await this.http.post<AdminBillDetail>(`/admin/bills/${billId}/mark-paid`, {});
    }

    //-- Payments page: mana packs and bill payments, newest first, optionally of one status
    async listPayments(page: number, status?: AdminPaymentStatus) {
        return await this.http.get<AdminPaymentList>(`/admin/payments?${stringifyQueries({ page, status })}`, {}, { noCache: true });
    }

    //-- the admin checked the bank and the money is there: settled like a matched transfer
    async acceptPayment(type: AdminPaymentType, id: string) {
        return await this.http.post<SuccessResponse>(`/admin/payments/${type}/${id}/accept`, {});
    }

    async getSkillCatalog() {
        return await this.http.get<AdminSkillCatalog>("/admin/skills", {}, { noCache: true });
    }

    async createSkill(body: CreateSkillBody) {
        return await this.http.post<AdminVersionRef>("/admin/skills", body);
    }

    //-- one role's required skills and suggested packs
    async saveRoleSkills(role: Role, body: AdminRoleSkills) {
        return await this.http.put<AdminSkillCatalog>(`/admin/role-defaults/${role}`, body);
    }

    async createSkillPack(body: SaveSkillPackBody) {
        return await this.http.post<AdminSkillCatalog>("/admin/skill-packs", body);
    }

    async updateSkillPack(id: string, body: SaveSkillPackBody) {
        return await this.http.put<AdminSkillCatalog>(`/admin/skill-packs/${id}`, body);
    }

    //-- also leaves every role's suggested packs
    async removeSkillPack(id: string) {
        return await this.http.delete<AdminSkillCatalog>(`/admin/skill-packs/${id}`);
    }

    async getSkill(skillId: string) {
        return await this.http.get<AdminSkillDetail>(`/admin/skills/${encodeURIComponent(skillId)}`, {}, { noCache: true });
    }

    async updateSkill(skillId: string, body: UpdateSkillBody) {
        return await this.http.put<AdminSkillDetail>(`/admin/skills/${encodeURIComponent(skillId)}`, body);
    }

    async removeSkill(skillId: string) {
        return await this.http.delete<SuccessResponse>(`/admin/skills/${encodeURIComponent(skillId)}`);
    }

    //-- opens the skill's draft, creating one from the current version when there is none
    async openDraft(skillId: string) {
        return await this.http.post<AdminVersionRef>(`/admin/skills/${encodeURIComponent(skillId)}/versions`, {});
    }

    async getVersion(skillId: string, version: number) {
        return await this.http.get<AdminSkillVersionDetail>(
            `/admin/skills/${encodeURIComponent(skillId)}/versions/${version}`,
            {},
            { noCache: true },
        );
    }

    async saveDraft(skillId: string, version: number, body: SaveSkillVersionBody) {
        return await this.http.put<AdminSkillVersionDetail>(`/admin/skills/${encodeURIComponent(skillId)}/versions/${version}`, body);
    }

    async publish(skillId: string, version: number, body: SaveSkillVersionBody) {
        return await this.http.post<AdminVersionRef>(
            `/admin/skills/${encodeURIComponent(skillId)}/versions/${version}/publish`,
            body,
        );
    }

    async deleteDraft(skillId: string, version: number) {
        return await this.http.delete<AdminSkillDetail>(`/admin/skills/${encodeURIComponent(skillId)}/versions/${version}`);
    }

    async deprecate(skillId: string, version: number) {
        return await this.http.post<AdminSkillDetail>(`/admin/skills/${encodeURIComponent(skillId)}/versions/${version}/deprecate`, {});
    }

    async getSettings() {
        return await this.http.get<AdminSettings>("/admin/settings", {}, { noCache: true });
    }

    async updateSettings(body: UpdateAdminSettingsBody) {
        return await this.http.put<AdminSettings>("/admin/settings", body);
    }
}
