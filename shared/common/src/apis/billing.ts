import { AbstractHttpClient } from "@clairejs/client";
import { Register } from "@clairejs/core";

import { BuyManaBody, ManaInfo, ManaPurchaseInfo } from "../dtos/mana";

//-- the company's mana and bills (docs/platform-tokens-billing-plan.md)
@Register()
export class BillingApi {
    constructor(private readonly http: AbstractHttpClient) {}

    async getMana() {
        return await this.http.get<ManaInfo>("/billing/mana", {}, { noCache: true });
    }

    //-- a pending purchase with its transfer details (QR)
    async buyMana(body: BuyManaBody) {
        return await this.http.post<ManaPurchaseInfo>("/billing/mana/purchases", body);
    }

    //-- polled while the QR is shown
    async getPurchase(id: string) {
        return await this.http.get<ManaPurchaseInfo>(`/billing/mana/purchases/${id}`, {}, { noCache: true });
    }
}
