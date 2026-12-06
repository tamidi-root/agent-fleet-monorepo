import { Data, DataType, ElementDto, Enum, Field } from "@clairejs/core";

import { BillPaymentAttemptStatus, BillPaymentMethod } from "../models/bill-payment-attempt";
import { BillState } from "./bill";

export const ADMIN_BILLS_PER_PAGE = 50;

@Data()
export class AdminBillQuery {
    @Field({})
    page?: number;

    @Field({ description: "One company's bills" })
    tenantId?: string;
}

//-- one issued bill in the admin's Billing list
@Data()
export class AdminBillRow {
    @Field({ isRequired: true })
    id!: string;

    @Field({ isRequired: true })
    tenantId!: string;

    @Field({ isRequired: true })
    tenantName!: string;

    @Field({ isRequired: true })
    number!: number;

    @Field({ isRequired: true, isTimestamp: true })
    periodStart!: number;

    @Field({ isRequired: true, isTimestamp: true })
    periodEnd!: number;

    @Field({ isRequired: true, ...Enum(BillState) })
    state!: BillState;

    @Field({ isRequired: true, description: "Charges + VAT, US cents" })
    totalCents!: number;

    @Field({ isRequired: true, description: "What the company transfers, in its currency", floating: true })
    totalQuote!: number;

    @Field({ isRequired: true })
    currency!: string;

    @Field({ isRequired: true, isTimestamp: true })
    issuedAt!: number;

    @Field({ isRequired: true, isTimestamp: true })
    dueAt!: number;

    @Field({ isTimestamp: true })
    paidAt?: number;
}

@Data()
export class AdminBillList {
    @Field({ description: "Newest period first", isRequired: true, ...ElementDto(AdminBillRow), vectorProps: { elementDataType: DataType.OBJECT } })
    bills!: AdminBillRow[];

    @Field({ isRequired: true, description: "Bills matching the filter, in all" })
    total!: number;

    @Field({ isRequired: true })
    page!: number;
}

//-- one try at paying a bill, from the payment log
@Data()
export class AdminBillPayment {
    @Field({ isRequired: true })
    id!: string;

    @Field({ isRequired: true, isTimestamp: true })
    createdAt!: number;

    @Field({ isRequired: true, ...Enum(BillPaymentMethod) })
    method!: BillPaymentMethod;

    @Field({ isRequired: true, ...Enum(BillPaymentAttemptStatus) })
    status!: BillPaymentAttemptStatus;

    @Field({ isRequired: true, floating: true })
    amount!: number;

    @Field({ isRequired: true })
    currency!: string;

    @Field({})
    paymentRef?: string;

    @Field({ floating: true })
    receivedAmount?: number;

    @Field({ isTimestamp: true })
    paidAt?: number;

    @Field({})
    gateway?: string;

    @Field({})
    transactionId?: string;

    @Field({})
    byAdmin?: string;

    @Field({})
    error?: string;
}

//-- an issued bill's breakdown, its payments and its VAT e-invoice. Mana is by part, not by agent: the admin doesn't
//-- see a company's agents.
@Data()
export class AdminBillDetail extends AdminBillRow {
    @Field({ isRequired: true })
    members!: number;

    @Field({ isRequired: true })
    memberDays!: number;

    @Field({ isRequired: true })
    memberCents!: number;

    @Field({ isRequired: true })
    computers!: number;

    @Field({ isRequired: true })
    computerDays!: number;

    @Field({ isRequired: true })
    computerCents!: number;

    @Field({ isRequired: true })
    storageCents!: number;

    @Field({ isRequired: true, floating: true })
    vatRate!: number;

    @Field({ isRequired: true })
    vatCents!: number;

    @Field({ isRequired: true, description: "Charges before VAT, in the quote currency", floating: true })
    amountQuote!: number;

    @Field({ isRequired: true, floating: true })
    vatQuote!: number;

    @Field({ isRequired: true, description: "Mana used in the month (prepaid, on the bill for the record)", floating: true })
    manaUsed!: number;

    @Field({ isRequired: true, floating: true })
    manaChat!: number;

    @Field({ isRequired: true, floating: true })
    manaTask!: number;

    @Field({ isRequired: true, floating: true })
    manaMemory!: number;

    @Field({ isRequired: true, description: "Mana bought in the month" })
    manaBought!: number;

    @Field({ description: "The transfer memo given to the company" })
    paymentRef?: string;

    @Field({ description: "PENDING, ISSUED, PUSHED or FAILED; unset until the bill is paid" })
    invoiceStatus?: string;

    @Field({ description: "Series and number, once issued" })
    invoiceNo?: string;

    @Field({ description: "Oldest first", isRequired: true, ...ElementDto(AdminBillPayment), vectorProps: { elementDataType: DataType.OBJECT } })
    payments!: AdminBillPayment[];
}
