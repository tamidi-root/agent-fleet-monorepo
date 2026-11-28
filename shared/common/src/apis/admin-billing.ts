import { AbstractHttpClient } from "@clairejs/client";
import { Register } from "@clairejs/core";

import {
    AdminBillingSetup,
    LinkedBankAccounts,
    LinkRedirect,
    ListVatInvoiceTemplatesBody,
    LookupBankAccountsBody,
    ReuseBankAccountBody,
    SaveVatInvoiceConfigBody,
    VatInvoiceTemplates,
} from "../dtos/billing-setup";

//-- Platform admin, Billing tab: the receiving bank account and the e-invoice provider account.
@Register()
export class AdminBillingApi {
    constructor(private readonly http: AbstractHttpClient) {}

    async getSetup() {
        return await this.http.get<AdminBillingSetup>("/admin/billing/setup", {}, { noCache: true });
    }

    //-- payout account: link with SePay (a hosted page), or reuse a link the payment service already holds
    async prepareLink() {
        return await this.http.post<LinkRedirect>("/admin/billing/payout/prepare-link", {});
    }

    async lookupLinked(body: LookupBankAccountsBody) {
        return await this.http.post<LinkedBankAccounts>("/admin/billing/payout/lookup", body);
    }

    async reuseLinked(body: ReuseBankAccountBody) {
        return await this.http.post<AdminBillingSetup>("/admin/billing/payout/reuse", body);
    }

    async prepareUnlink() {
        return await this.http.post<LinkRedirect>("/admin/billing/payout/prepare-unlink", {});
    }

    //-- e-invoice provider account
    async listTemplates(body: ListVatInvoiceTemplatesBody) {
        return await this.http.post<VatInvoiceTemplates>("/admin/billing/einvoice/templates", body);
    }

    async saveEinvoice(body: SaveVatInvoiceConfigBody) {
        return await this.http.post<AdminBillingSetup>("/admin/billing/einvoice", body);
    }

    async refreshTemplates() {
        return await this.http.post<AdminBillingSetup>("/admin/billing/einvoice/refresh-templates", {});
    }

    async disableEinvoice() {
        return await this.http.post<AdminBillingSetup>("/admin/billing/einvoice/disable", {});
    }
}
