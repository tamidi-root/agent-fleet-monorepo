import { Data, DataType, ElementDto, Enum, Field } from "@clairejs/core";

import { type TenantBill, TenantBillStatus } from "../models/tenant-bill";

//-- what the console shows for a bill
export enum BillState {
    IN_PROGRESS = "IN_PROGRESS", //-- the running month, projected
    DUE = "DUE", //-- issued, unpaid, before its due date
    OVERDUE = "OVERDUE", //-- unpaid past its due date: the company is restricted
    PAID = "PAID",
}

export const BILLS_PER_PAGE = 20;

//-- an issued bill's state: paid, or unpaid before or past its due date
export const billStateOf = (bill: Pick<TenantBill, "status" | "dueAt">, now = Date.now()) =>
    bill.status === TenantBillStatus.PAID ? BillState.PAID : bill.dueAt <= now ? BillState.OVERDUE : BillState.DUE;

@Data()
export class BillSummary {
    @Field({ description: "Unset: the running month (not issued yet)" })
    id?: string;

    @Field({ description: "1, 2, 3… per company; unset for the running month" })
    number?: number;

    @Field({ isRequired: true, isTimestamp: true })
    periodStart!: number;

    @Field({ isRequired: true, isTimestamp: true })
    periodEnd!: number;

    @Field({ isRequired: true, ...Enum(BillState) })
    state!: BillState;

    @Field({ isRequired: true, description: "Charges + VAT, US cents (so far, for the running month)" })
    totalCents!: number;

    @Field({ isRequired: true, floating: true })
    manaUsed!: number;

    @Field({ isTimestamp: true })
    dueAt?: number;

    @Field({ isTimestamp: true })
    paidAt?: number;
}

@Data()
export class BillPage {
    @Field({ description: "The running month first on page 1, then issued bills, newest first", isRequired: true, ...ElementDto(BillSummary), vectorProps: { elementDataType: DataType.OBJECT } })
    bills!: BillSummary[];

    @Field({ isRequired: true, description: "Issued bills in all" })
    total!: number;

    @Field({ isRequired: true })
    page!: number;
}

//-- one agent's mana in the month, by part
@Data()
export class BillAgentUsage {
    @Field({ isRequired: true })
    agentId!: string;

    @Field({ isRequired: true })
    name!: string;

    @Field({ isRequired: true, floating: true })
    chat!: number;

    @Field({ isRequired: true, floating: true })
    task!: number;

    @Field({ isRequired: true, floating: true })
    memory!: number;
}

@Data()
export class BillDetail extends BillSummary {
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

    @Field({ description: "Issued bills: the amount to transfer, in the quote currency", floating: true })
    totalQuote?: number;

    @Field({})
    currency?: string;

    @Field({ isRequired: true, ...ElementDto(BillAgentUsage), vectorProps: { elementDataType: DataType.OBJECT } })
    usage!: BillAgentUsage[];

    @Field({
        description: "Spend on the company's own keys, USD at list price, as the agents report it (not billed)",
        isRequired: true,
        ...ElementDto(BillAgentUsage),
        vectorProps: { elementDataType: DataType.OBJECT },
    })
    ownKeyUsage!: BillAgentUsage[];

    @Field({ isRequired: true, description: "Mana bought in the month" })
    manaBought!: number;

    @Field({ isRequired: true })
    purchases!: number;
}

//-- a due bill's transfer: same QR flow as a mana purchase
@Data()
export class BillPayment {
    @Field({ isRequired: true })
    billId!: string;

    @Field({ isRequired: true, floating: true })
    total!: number;

    @Field({ isRequired: true })
    currency!: string;

    @Field({ isRequired: true, description: "The transfer memo" })
    paymentRef!: string;

    @Field({ description: "VietQR image of the transfer" })
    qrUrl?: string;

    @Field({})
    bankName?: string;

    @Field({})
    bankAccountNumber?: string;

    @Field({})
    accountHolderName?: string;

    @Field({ isRequired: true })
    paid!: boolean;
}

//-- the console's banner: set while the company is restricted
@Data()
export class BillRestriction {
    @Field({ isRequired: true, isTimestamp: true })
    since!: number;

    @Field({ isRequired: true })
    billId!: string;

    @Field({ isRequired: true })
    number!: number;
}

@Data()
export class BillPageQuery {
    @Field({})
    page?: number;
}

//-- the buyer on the company's VAT e-invoices (the tenant owner sets it); empty = the company name, without a tax code
@Data()
export class InvoiceInfo {
    @Field({ description: "Legal name", textLength: 256 })
    name?: string;

    @Field({ textLength: 512 })
    address?: string;

    @Field({ description: "10 digits, or 10-3 for a branch; 12 for a person", textLength: 16 })
    taxCode?: string;
}

const TAX_CODE = /^(\d{10}(-\d{3})?|\d{12})$/;

//-- what's wrong with the info, if anything: a tax code names a company, so it needs the legal name and address
export const invoiceInfoProblem = (info: InvoiceInfo): "taxCode" | "nameRequired" | "addressRequired" | undefined => {
    if (!info.taxCode) return undefined;
    if (!TAX_CODE.test(info.taxCode)) return "taxCode";
    if (!info.name) return "nameRequired";
    if (!info.address) return "addressRequired";
    return undefined;
};
