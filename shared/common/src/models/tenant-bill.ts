import { AbstractModel, Column, Enum, FK, Index, Model } from "@clairejs/core";

import { Tenant } from "./tenant";

export enum TenantBillStatus {
    ISSUED = "ISSUED", //-- due: paid by bank transfer; restricted 7 days after issue while unpaid
    PAID = "PAID",
}

//-- A company's monthly bill (docs/platform-tokens-billing-plan.md §3.5): the platform charges of one month, frozen on
//-- INVOICE_DAY, plus the mana used that month (prepaid, so usage only). The running month isn't stored: it is
//-- projected when asked.
@Model()
@Index(
    [
        ["tenantId", 1],
        ["periodStart", 1],
    ],
    { unique: true },
)
@Index([["paymentRef", 1]], { unique: true, ifExist: ["paymentRef"] })
@Index([
    ["status", 1],
    ["dueAt", 1],
])
//-- the admin's Billing list, newest first
@Index([["periodStart", -1]])
export class TenantBill extends AbstractModel {
    @Column({ isRequired: true, ...FK({ model: Tenant }) })
    tenantId!: string;

    @Column({ isRequired: true, description: "1, 2, 3… per company" })
    number!: number;

    @Column({ isRequired: true, isTimestamp: true, description: "First day billed (the month's start, or the company's create day)" })
    periodStart!: number;

    @Column({ isRequired: true, isTimestamp: true, description: "Last day of the month" })
    periodEnd!: number;

    @Column({ isRequired: true, ...Enum(TenantBillStatus) })
    status!: TenantBillStatus;

    @Column({ isRequired: true })
    members!: number;

    @Column({ isRequired: true })
    memberDays!: number;

    @Column({ isRequired: true })
    memberCents!: number;

    @Column({ isRequired: true })
    computers!: number;

    @Column({ isRequired: true })
    computerDays!: number;

    @Column({ isRequired: true })
    computerCents!: number;

    @Column({ isRequired: true, description: "Platform storage over the free GB" })
    storageCents!: number;

    @Column({ isRequired: true, floating: true })
    vatRate!: number;

    @Column({ isRequired: true })
    vatCents!: number;

    @Column({ isRequired: true, description: "Charges + VAT, US cents" })
    totalCents!: number;

    @Column({ isRequired: true, description: "Mana used in the month (platform tokens), for the record", floating: true })
    manaUsed!: number;

    @Column({ isRequired: true, textLength: 8 })
    currency!: string;

    @Column({ isRequired: true, description: "Charges before VAT in the quote currency, on the issue day", floating: true })
    amountQuote!: number;

    @Column({ isRequired: true, floating: true })
    vatQuote!: number;

    @Column({ isRequired: true, floating: true })
    totalQuote!: number;

    @Column({ isRequired: true, isTimestamp: true })
    issuedAt!: number;

    @Column({ isRequired: true, isTimestamp: true, description: "Issue + 7 days: unpaid after this, the company is restricted" })
    dueAt!: number;

    @Column({ isTimestamp: true })
    paidAt?: number;

    @Column({ description: "The transfer's memo, made at the first Pay", textLength: 64 })
    paymentRef?: string;

    @Column({ isTimestamp: true, description: "The 2-days-left reminder was raised" })
    remindedAt?: number;
}
