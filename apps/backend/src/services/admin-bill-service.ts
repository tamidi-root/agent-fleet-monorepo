import { Register } from "@clairejs/core";
import { AbstractDbAdapter } from "@clairejs/orm";
import { AbstractService } from "@clairejs/server";

import {
    ADMIN_BILLS_PER_PAGE,
    type AdminBillDetail,
    type AdminBillList,
    type AdminBillRow,
    AiUsagePart,
    BillPaymentAttempt,
    billStateOf,
    ManaPurchase,
    ManaPurchaseStatus,
    Tenant,
    TenantBill,
} from "common";

import { Errors } from "../utils/errors";
import { monthOf } from "./admin-billing";
import { AiUsageService } from "./ai-usage-service";
import { IssuedInvoice } from "./vat-invoice-service";

const monthKey = (at: number) => new Date(at).toISOString().slice(0, 7);

//-- The admin's Billing page: issued bills across companies, and one bill's breakdown and payment log. Usage is
//-- summed over the company's agents: the admin doesn't see who they are.
@Register()
export class AdminBillService extends AbstractService {
    constructor(
        protected readonly db: AbstractDbAdapter,
        private readonly usage: AiUsageService,
    ) {
        super(db);
    }

    async list(page: number, tenantId?: string, now = Date.now()): Promise<AdminBillList> {
        const current = Math.max(1, Math.floor(page) || 1);
        const filter = tenantId ? { _eq: { tenantId } } : {};
        const { total, records: bills } = await this.db
            .use(TenantBill)
            .getMany(filter, { order: [{ periodStart: "desc" }, { number: "desc" }], limit: ADMIN_BILLS_PER_PAGE, page: current });
        const names = await this.tenantNames(bills.map((bill) => String(bill.tenantId)));
        return { bills: bills.map((bill) => this.row(bill, names, now)), total, page: current };
    }

    async detail(id: string, now = Date.now()): Promise<AdminBillDetail> {
        const bill = await this.db.use(TenantBill).getById(id).catch(() => undefined);
        if (!bill) throw Errors.NOT_FOUND("Bill not found");
        const tenantId = String(bill.tenantId);
        const month = monthOf(bill.periodStart);
        const [names, byAgent, bought, payments, invoice] = await Promise.all([
            this.tenantNames([tenantId]),
            this.usage.byAgent(tenantId, monthKey(bill.periodStart)),
            this.db.use(ManaPurchase).getRecords(
                { _and: [{ _eq: { tenantId, status: ManaPurchaseStatus.PAID } }, { _gte: { paidAt: month.start } }, { _lt: { paidAt: month.next } }] },
                { projection: ["mana"] },
            ),
            this.db.use(BillPaymentAttempt).getRecords({ _eq: { billId: bill.id } }, { order: [{ createdAt: "asc" }] }),
            this.db.use(IssuedInvoice).getOne({ _eq: { refId: `bill-${bill.id}` } }, { projection: ["status", "invSeries", "invNo"] }),
        ]);
        const mana = { chat: 0, task: 0, memory: 0 };
        for (const parts of byAgent.values()) for (const part of Object.values(AiUsagePart)) mana[part] += parts[part] || 0;

        return {
            ...this.row(bill, names, now),
            members: bill.members,
            memberDays: bill.memberDays,
            memberCents: bill.memberCents,
            computers: bill.computers,
            computerDays: bill.computerDays,
            computerCents: bill.computerCents,
            storageCents: bill.storageCents,
            vatRate: bill.vatRate,
            vatCents: bill.vatCents,
            amountQuote: bill.amountQuote,
            vatQuote: bill.vatQuote,
            manaUsed: bill.manaUsed,
            manaChat: mana.chat,
            manaTask: mana.task,
            manaMemory: mana.memory,
            manaBought: bought.reduce((sum, purchase) => sum + purchase.mana, 0),
            ...(bill.paymentRef && { paymentRef: bill.paymentRef }),
            ...(invoice && { invoiceStatus: invoice.status }),
            ...(invoice?.invNo && { invoiceNo: [invoice.invSeries, invoice.invNo].filter(Boolean).join(" ") }),
            payments: payments.map((payment) => ({
                id: payment.id,
                createdAt: payment.createdAt,
                method: payment.method,
                status: payment.status,
                amount: payment.amount,
                currency: payment.currency,
                ...(payment.paymentRef && { paymentRef: payment.paymentRef }),
                ...(typeof payment.receivedAmount === "number" && { receivedAmount: payment.receivedAmount }),
                ...(payment.paidAt && { paidAt: payment.paidAt }),
                ...(payment.gateway && { gateway: payment.gateway }),
                ...(payment.transactionId && { transactionId: payment.transactionId }),
                ...(payment.byAdmin && { byAdmin: payment.byAdmin }),
                ...(payment.error && { error: payment.error }),
            })),
        };
    }

    private async tenantNames(ids: string[]) {
        const unique = [...new Set(ids)];
        const tenants = unique.length ? await this.db.use(Tenant).getByIds(unique, { projection: ["id", "name"] }) : [];
        return new Map(tenants.map((tenant) => [String(tenant.id), tenant.name]));
    }

    private row(bill: TenantBill, names: Map<string, string>, now: number): AdminBillRow {
        const tenantId = String(bill.tenantId);
        return {
            id: bill.id,
            tenantId,
            tenantName: names.get(tenantId) || "",
            number: bill.number,
            periodStart: bill.periodStart,
            periodEnd: bill.periodEnd,
            state: billStateOf(bill, now),
            totalCents: bill.totalCents,
            totalQuote: bill.totalQuote,
            currency: bill.currency,
            issuedAt: bill.issuedAt,
            dueAt: bill.dueAt,
            ...(bill.paidAt && { paidAt: bill.paidAt }),
        };
    }
}
