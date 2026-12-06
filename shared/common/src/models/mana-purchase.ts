import { AbstractModel, Column, Enum, FK, Index, Model } from "@clairejs/core";

import { Tenant } from "./tenant";

export enum ManaPurchaseStatus {
    PENDING = "PENDING", //-- the QR is shown, no transfer yet
    PAID = "PAID",
    EXPIRED = "EXPIRED", //-- no transfer in 24 hours; a later transfer is still credited
}

//-- A mana pack bought by bank transfer (docs/platform-tokens-billing-plan.md §3.2). The payment service matches the
//-- transfer by its memo (paymentRef) and calls back with payment.paid.
@Model()
@Index([["paymentRef", 1]], { unique: true })
@Index([
    ["tenantId", 1],
    ["createdAt", -1],
])
export class ManaPurchase extends AbstractModel {
    @Column({ isRequired: true, ...FK({ model: Tenant }) })
    tenantId!: string;

    @Column({ isRequired: true, description: "The pack, in US dollars" })
    usd!: number;

    @Column({ isRequired: true })
    mana!: number;

    @Column({ isRequired: true, description: "Price before VAT, in the quote currency", floating: true })
    amountQuote!: number;

    @Column({ isRequired: true, floating: true })
    vatRate!: number;

    @Column({ isRequired: true, floating: true })
    vatQuote!: number;

    @Column({ isRequired: true, description: "What is transferred", floating: true })
    totalQuote!: number;

    @Column({ isRequired: true, textLength: 8 })
    currency!: string;

    @Column({ isRequired: true, description: "The payment service's reference, the transfer memo", textLength: 64 })
    paymentRef!: string;

    @Column({ isRequired: true, ...Enum(ManaPurchaseStatus) })
    status!: ManaPurchaseStatus;

    @Column({ isRequired: true, isTimestamp: true })
    expiresAt!: number;

    @Column({ isTimestamp: true })
    paidAt?: number;

    @Column({ description: "The team's budget on LiteLLM includes it", isTimestamp: true })
    syncedAt?: number;

    @Column({ description: "Who bought it (user id)" })
    userId?: string;

    @Column({ description: "The admin who accepted the transfer by hand", textLength: 256 })
    acceptedBy?: string;
}
