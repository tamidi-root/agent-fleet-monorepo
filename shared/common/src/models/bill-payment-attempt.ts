import { AbstractModel, Column, Enum, FK, Index, Model } from "@clairejs/core";

import { Tenant } from "./tenant";
import { TenantBill } from "./tenant-bill";

//-- how a bill was (or is being) paid; more ways (card) are added here
export enum BillPaymentMethod {
    BANK_TRANSFER = "BANK_TRANSFER", //-- VietQR transfer matched by the payment service
    MANUAL = "MANUAL", //-- an admin marked the bill paid by hand
}

export enum BillPaymentAttemptStatus {
    PENDING = "PENDING", //-- started, nothing received yet
    PAID = "PAID",
    FAILED = "FAILED",
}

//-- The payment log of a monthly bill: one row per try (Pay pressed, a card charged, an admin marking it paid),
//-- updated when the money arrives. A bill can have several: a failed card then a bank transfer, or a second transfer.
@Model()
@Index([
    ["billId", 1],
    ["createdAt", 1],
])
@Index([["paymentRef", 1]], { ifExist: ["paymentRef"] })
export class BillPaymentAttempt extends AbstractModel {
    @Column({ isRequired: true, ...FK({ model: Tenant }) })
    tenantId!: string;

    @Column({ isRequired: true, ...FK({ model: TenantBill }) })
    billId!: string;

    @Column({ isRequired: true, ...Enum(BillPaymentMethod) })
    method!: BillPaymentMethod;

    @Column({ isRequired: true, ...Enum(BillPaymentAttemptStatus) })
    status!: BillPaymentAttemptStatus;

    @Column({ isRequired: true, description: "What was asked, in the bill's quote currency", floating: true })
    amount!: number;

    @Column({ isRequired: true, textLength: 8 })
    currency!: string;

    @Column({ description: "The payment service's reference (the transfer memo)", textLength: 64 })
    paymentRef?: string;

    @Column({ description: "What arrived, when the payment service says", floating: true })
    receivedAmount?: number;

    @Column({ isTimestamp: true })
    paidAt?: number;

    @Column({ description: "The bank or card gateway", textLength: 64 })
    gateway?: string;

    @Column({ description: "The gateway's transaction id", textLength: 128 })
    transactionId?: string;

    @Column({ description: "The admin who marked it paid", textLength: 256 })
    byAdmin?: string;

    @Column({ description: "Why it failed", textLength: 1024 })
    error?: string;
}
