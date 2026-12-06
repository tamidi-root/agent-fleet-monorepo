import { AbstractHttpClient, stringifyQueries } from "@clairejs/client";
import { Register } from "@clairejs/core";

import { BillDetail, BillPage, BillPayment, BillRestriction, InvoiceInfo } from "../dtos/bill";
import { BuyManaBody, ManaInfo, ManaPurchaseInfo } from "../dtos/mana";

//-- the company's mana and bills (docs/platform-tokens-billing-plan.md)
@Register()
export class BillingApi {
    constructor(private readonly http: AbstractHttpClient) {}

    async getMana() {
        return await this.http.get<ManaInfo>("/billing/mana", {}, { noCache: true });
    }

    //-- the balance read now (not waiting for the hourly refresh), and saved
    async refreshMana() {
        return await this.http.post<ManaInfo>("/billing/mana/refresh", {});
    }

    //-- a pending purchase with its transfer details (QR)
    async buyMana(body: BuyManaBody) {
        return await this.http.post<ManaPurchaseInfo>("/billing/mana/purchases", body);
    }

    //-- polled while the QR is shown
    async getPurchase(id: string) {
        return await this.http.get<ManaPurchaseInfo>(`/billing/mana/purchases/${id}`, {}, { noCache: true });
    }

    //-- the running month first (page 1), then issued bills, newest first
    async getBills(page: number) {
        return await this.http.get<BillPage>(`/billing/bills?${stringifyQueries({ page })}`, {}, { noCache: true });
    }

    //-- "current": the running month
    async getBill(id: string) {
        return await this.http.get<BillDetail>(`/billing/bills/${id}`, {}, { noCache: true });
    }

    //-- the transfer for a due bill (the same one each time it's asked)
    async payBill(id: string) {
        return await this.http.post<BillPayment>(`/billing/bills/${id}/pay`, {});
    }

    //-- polled while the QR is shown
    async getBillPayment(id: string) {
        return await this.http.get<BillPayment>(`/billing/bills/${id}/payment`, {}, { noCache: true });
    }

    //-- set while a bill is overdue (the console's banner); empty otherwise
    async getRestriction() {
        return await this.http.get<Partial<BillRestriction>>("/billing/restriction", {}, { noCache: true });
    }

    //-- the buyer on the company's VAT invoices
    async getInvoiceInfo() {
        return await this.http.get<InvoiceInfo>("/billing/invoice-info", {}, { noCache: true });
    }

    //-- tenant owner only
    async saveInvoiceInfo(body: InvoiceInfo) {
        return await this.http.post<InvoiceInfo>("/billing/invoice-info", body);
    }
}
