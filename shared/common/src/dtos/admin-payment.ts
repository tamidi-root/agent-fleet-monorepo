import { Data, DataType, ElementDto, Enum, Field } from "@clairejs/core";

import { BillPaymentMethod } from "../models/bill-payment-attempt";

export const ADMIN_PAYMENTS_PER_PAGE = 50;

//-- what a payment is for: a mana pack (ManaPurchase) or a monthly bill (BillPaymentAttempt)
export enum AdminPaymentType {
    MANA = "MANA",
    BILL = "BILL",
}

export enum AdminPaymentStatus {
    PENDING = "PENDING", //-- the transfer was asked for, nothing received yet
    PAID = "PAID",
    EXPIRED = "EXPIRED", //-- mana: no transfer within a day
    FAILED = "FAILED",
}

//-- one payment in the admin's Payments list
@Data()
export class AdminPaymentRow {
    @Field({ description: "The ManaPurchase or BillPaymentAttempt id", isRequired: true })
    id!: string;

    @Field({ isRequired: true, ...Enum(AdminPaymentType) })
    type!: AdminPaymentType;

    @Field({ isRequired: true, ...Enum(AdminPaymentStatus) })
    status!: AdminPaymentStatus;

    @Field({ isRequired: true })
    tenantId!: string;

    @Field({ isRequired: true })
    tenantName!: string;

    @Field({ description: "MANA: the email of the person who bought it" })
    paidBy?: string;

    @Field({ description: "MANA: the pack's mana" })
    mana?: number;

    @Field({ description: "BILL: the bill" })
    billId?: string;

    @Field({})
    billNumber?: number;

    @Field({ description: "BILL: bank transfer or marked paid by an admin", ...Enum(BillPaymentMethod) })
    method?: BillPaymentMethod;

    @Field({ description: "What is transferred, VAT included", isRequired: true, floating: true })
    amount!: number;

    @Field({ isRequired: true })
    currency!: string;

    @Field({ description: "The transfer memo" })
    paymentRef?: string;

    @Field({ isRequired: true, isTimestamp: true })
    createdAt!: number;

    @Field({ isTimestamp: true })
    paidAt?: number;

    @Field({ description: "The admin who accepted it by hand" })
    acceptedBy?: string;
}

@Data()
export class AdminPaymentList {
    @Field({ description: "Newest first", isRequired: true, ...ElementDto(AdminPaymentRow), vectorProps: { elementDataType: DataType.OBJECT } })
    payments!: AdminPaymentRow[];

    @Field({ isRequired: true, description: "Payments matching the filter, in all" })
    total!: number;

    @Field({ isRequired: true })
    page!: number;
}

@Data()
export class AdminPaymentQuery {
    @Field({})
    page?: number;

    @Field({ ...Enum(AdminPaymentStatus) })
    status?: AdminPaymentStatus;
}

@Data()
export class AdminPaymentParam {
    @Field({ isRequired: true, ...Enum(AdminPaymentType) })
    type!: AdminPaymentType;

    @Field({ isRequired: true })
    id!: string;
}
