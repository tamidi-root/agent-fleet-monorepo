import { AbstractLogger, Register } from "@clairejs/core";
import { AbstractDbAdapter } from "@clairejs/orm";
import { AbstractService } from "@clairejs/server";
import { buildVietQrUrl, type PaymentPaidData } from "tamidi-payment-sdk/backend";

import {
    Agent,
    Attention,
    AttentionKind,
    AttentionState,
    type BillDetail,
    BillPaymentAttempt,
    BillPaymentAttemptStatus,
    BillPaymentMethod,
    type BillPage,
    type BillPayment,
    type BillRestriction,
    BILLS_PER_PAGE,
    AiUsagePart,
    BillState,
    billStateOf,
    type BillSummary,
    DEFAULT_INVOICE_BILL_LINE,
    DEFAULT_QUOTE_RATIO,
    DEFAULT_VAT_RATE,
    invoiceBillLine,
    ManaPurchase,
    ManaPurchaseStatus,
    RealtimeEventType,
    type SystemSetting,
    Tenant,
    TenantBill,
    TenantBillStatus,
} from "common";

import { Errors } from "../utils/errors";
import { monthOf, projectMonth } from "./admin-billing";
import { AdminTenantService } from "./admin-tenant-service";
import { AiUsageService } from "./ai-usage-service";
import { BillingSetupService } from "./billing-setup-service";
import { MemoryService } from "./memory-service";
import { PaymentGateway } from "./payment-gateway";
import { PlatformTokenService } from "./platform-token-service";
import { clearable } from "./project-service";
import { RealtimeEventService } from "./realtime/realtime-event-service";
import { SystemSettingService } from "./system-setting-service";
import { VatInvoiceService } from "./vat-invoice-service";

const DAY_MS = 24 * 60 * 60 * 1000;
//-- unpaid this long after it's issued, the company is restricted
export const BILL_DUE_DAYS = 7;
//-- the reminder: this many days before the due date
const REMIND_DAYS_LEFT = 2;

const monthKey = (at: number) => new Date(at).toISOString().slice(0, 7);
const vnd = (amount: number) => `${Math.round(amount).toLocaleString("en-US")}₫`;
const shortDate = (at: number) => new Date(at).toLocaleDateString("en-GB", { day: "numeric", month: "short", timeZone: "UTC" });

interface Charges {
    periodStart: number;
    periodEnd: number;
    members: number;
    memberDays: number;
    memberCents: number;
    computers: number;
    computerDays: number;
    computerCents: number;
    storageCents: number;
    vatRate: number;
    vatCents: number;
    totalCents: number;
}

//-- A company's monthly bills (docs/platform-tokens-billing-plan.md §3.5, §3.6): issued on INVOICE_DAY for the month
//-- before, paid by bank transfer; unpaid 7 days after issue, the company is restricted until it pays.
@Register()
export class BillService extends AbstractService {
    constructor(
        protected readonly db: AbstractDbAdapter,
        private readonly logger: AbstractLogger,
        private readonly settings: SystemSettingService,
        private readonly tenants: AdminTenantService,
        private readonly memory: MemoryService,
        private readonly usage: AiUsageService,
        private readonly gateway: PaymentGateway,
        private readonly billingSetup: BillingSetupService,
        private readonly platformTokens: PlatformTokenService,
        private readonly realtime: RealtimeEventService,
        private readonly invoices: VatInvoiceService,
    ) {
        super(db);
    }

    //-- the console: the running month first on page 1, then issued bills, newest first
    async list(tenant: Tenant, page: number, now = Date.now()): Promise<BillPage> {
        const current = Math.max(1, Math.floor(page) || 1);
        const [total, bills] = await Promise.all([
            this.db.use(TenantBill).count({ _eq: { tenantId: tenant.id } }),
            //-- a dozen bills a year: the pages before are read and skipped
            this.db.use(TenantBill).getRecords({ _eq: { tenantId: tenant.id } }, { order: [{ periodStart: "desc" }], limit: BILLS_PER_PAGE * current }),
        ]);
        const summaries = bills.slice(BILLS_PER_PAGE * (current - 1)).map((bill) => this.summary(bill, now));
        if (current === 1) summaries.unshift(await this.running(tenant, now));
        return { bills: summaries, total, page: current };
    }

    //-- "current": the running month, projected
    async detail(tenant: Tenant, id: string, now = Date.now()): Promise<BillDetail> {
        if (id === "current") {
            const month = monthOf(now);
            const [charges, usage, ownKeyUsage, bought] = await Promise.all([
                this.charges(tenant, month.start),
                this.usageOf(tenant.id, month.start),
                this.ownKeyUsageOf(tenant.id, month.start),
                this.boughtIn(tenant.id, month.start),
            ]);
            return { ...(await this.running(tenant, now, charges, usage.total)), ...charges, usage: usage.agents, ownKeyUsage, ...bought };
        }
        const bill = await this.requireBill(tenant.id, id);
        const [usage, ownKeyUsage, bought] = await Promise.all([
            this.usageOf(tenant.id, bill.periodStart),
            this.ownKeyUsageOf(tenant.id, bill.periodStart),
            this.boughtIn(tenant.id, bill.periodStart),
        ]);
        return {
            ...this.summary(bill, now),
            members: bill.members,
            memberDays: bill.memberDays,
            memberCents: bill.memberCents,
            computers: bill.computers,
            computerDays: bill.computerDays,
            computerCents: bill.computerCents,
            storageCents: bill.storageCents,
            vatRate: bill.vatRate,
            vatCents: bill.vatCents,
            totalQuote: bill.totalQuote,
            currency: bill.currency,
            usage: usage.agents,
            ownKeyUsage,
            ...bought,
        };
    }

    //-- the transfer for a due bill: made once, the same QR each time it's asked
    async pay(tenant: Tenant, id: string): Promise<BillPayment> {
        let bill = await this.requireBill(tenant.id, id);
        const payout = await this.billingSetup.linkedPayoutAccount();
        if (bill.status === TenantBillStatus.ISSUED && !bill.paymentRef) {
            if (!payout?.paymentBankAccountId) {
                throw Errors.PAYMENT_NOT_CONFIGURED("Payments are not open yet");
            }
            const payment = await this.gateway.call((client) =>
                client.createPayment({ bankAccountId: payout.paymentBankAccountId!, amount: bill.totalQuote, beneficiary: payout.accountHolderName }),
            );
            await this.db.use(TenantBill).updateById(bill.id, { paymentRef: payment.paymentRef });
            await this.db.use(BillPaymentAttempt).createOne({
                tenantId: bill.tenantId,
                billId: bill.id,
                method: BillPaymentMethod.BANK_TRANSFER,
                status: BillPaymentAttemptStatus.PENDING,
                amount: bill.totalQuote,
                currency: bill.currency,
                paymentRef: payment.paymentRef,
            });
            bill = { ...bill, paymentRef: payment.paymentRef };
        }
        return this.paymentOf(bill, payout);
    }

    async payment(tenant: Tenant, id: string): Promise<BillPayment> {
        return this.paymentOf(await this.requireBill(tenant.id, id), await this.billingSetup.linkedPayoutAccount());
    }

    //-- set while the company is restricted: the oldest overdue bill
    async restriction(tenant: Tenant): Promise<BillRestriction | undefined> {
        if (!tenant.restrictedAt) return undefined;
        //-- the oldest unpaid bill that was already overdue when the company was restricted
        const [bill] = await this.db.use(TenantBill).getRecords(
            { _and: [{ _eq: { tenantId: tenant.id, status: TenantBillStatus.ISSUED } }, { _lte: { dueAt: tenant.restrictedAt } }] },
            { order: [{ periodStart: "asc" }], limit: 1 },
        );
        return bill ? { since: tenant.restrictedAt, billId: bill.id, number: bill.number } : undefined;
    }

    //-- payment.paid: false when the reference isn't a bill's. Logged even when the bill is already paid (a second
    //-- transfer), so the admin sees it.
    async applyPaid(paymentRef: string, paid: Partial<PaymentPaidData> = {}) {
        const bill = await this.db.use(TenantBill).getOne({ _eq: { paymentRef } });
        if (!bill) return false;
        const at = paid.paidAt || Date.now();
        const received = {
            status: BillPaymentAttemptStatus.PAID,
            paidAt: at,
            ...(typeof paid.amount === "number" && { receivedAmount: paid.amount }),
            ...(paid.gateway && { gateway: paid.gateway.slice(0, 64) }),
            ...(paid.externalTransactionId && { transactionId: String(paid.externalTransactionId).slice(0, 128) }),
        };
        const attempt = await this.db.use(BillPaymentAttempt).getOne({ _eq: { paymentRef, status: BillPaymentAttemptStatus.PENDING } }, { projection: ["id"] });
        if (attempt) await this.db.use(BillPaymentAttempt).updateById(attempt.id, received);
        else
            await this.db.use(BillPaymentAttempt).createOne({
                tenantId: bill.tenantId,
                billId: bill.id,
                method: BillPaymentMethod.BANK_TRANSFER,
                amount: bill.totalQuote,
                currency: bill.currency,
                paymentRef,
                ...received,
            });
        await this.settlePaid(bill, at);
        return true;
    }

    //-- the bill is paid, however: the VAT invoice, then the attention item and restriction
    private async settlePaid(bill: TenantBill, at: number) {
        if (bill.status !== TenantBillStatus.PAID) {
            await this.db.use(TenantBill).updateById(bill.id, { status: TenantBillStatus.PAID, paidAt: at });
            this.logger.info("Bill paid", { tenantId: bill.tenantId, billId: bill.id, number: bill.number });
            const settings = await this.settings.getSettings();
            await this.invoices.issueFor({
                refId: `bill-${bill.id}`,
                tenantId: bill.tenantId,
                lines: [{ description: invoiceBillLine(settings?.INVOICE_BILL_LINE || DEFAULT_INVOICE_BILL_LINE, bill.periodStart), quantity: 1, grossLineTotal: bill.amountQuote }],
                vatRate: bill.vatRate,
                invoiceDate: at,
            });
        }
        await this.settle(bill.tenantId);
    }

    //-- Hourly: issue last month's bills once INVOICE_DAY is reached, remind 2 days before the due date, and restrict
    //-- companies with a bill past its due date.
    async run(now = Date.now()) {
        const settings = await this.settings.getSettings();
        const issued = await this.issueDue(settings, now);
        const reminded = await this.remind(now);
        const restricted = await this.restrict(now);
        return { issued, reminded, restricted };
    }

    //-- the admin marked a bill paid by hand (a transfer the payment service didn't match); nothing when already paid
    async markPaid(tenantId: string | undefined, billId: string, admin: string) {
        const bill = await this.db.use(TenantBill).getById(billId).catch(() => undefined);
        if (!bill || (tenantId && String(bill.tenantId) !== tenantId)) throw Errors.NOT_FOUND("Bill not found");
        if (bill.status === TenantBillStatus.PAID) return bill;
        const at = Date.now();
        await this.db.use(BillPaymentAttempt).createOne({
            tenantId: bill.tenantId,
            billId: bill.id,
            method: BillPaymentMethod.MANUAL,
            status: BillPaymentAttemptStatus.PAID,
            amount: bill.totalQuote,
            currency: bill.currency,
            paidAt: at,
            byAdmin: admin.slice(0, 256),
        });
        await this.settlePaid(bill, at);
        return bill;
    }

    //-- the admin found the transfer of one payment try in the bank: that try is paid and the bill settled
    async acceptAttempt(attemptId: string, admin: string) {
        const attempt = await this.db.use(BillPaymentAttempt).getById(attemptId).catch(() => undefined);
        if (!attempt) throw Errors.NOT_FOUND("Payment not found");
        if (attempt.status === BillPaymentAttemptStatus.PAID) throw Errors.BAD_USER_INPUT("Already paid");
        const bill = await this.db.use(TenantBill).getById(attempt.billId).catch(() => undefined);
        if (!bill) throw Errors.NOT_FOUND("Bill not found");
        const at = Date.now();
        await this.db.use(BillPaymentAttempt).updateById(attempt.id, { status: BillPaymentAttemptStatus.PAID, paidAt: at, byAdmin: admin.slice(0, 256) });
        await this.settlePaid(bill, at);
    }

    private async issueDue(settings: SystemSetting | undefined, now: number) {
        const thisMonth = monthOf(now);
        const invoiceDay = settings?.INVOICE_DAY ?? 1;
        if (now < thisMonth.start + (invoiceDay - 1) * DAY_MS) return 0;
        const last = monthOf(thisMonth.start - 1);

        const tenants = await this.db.use(Tenant).getRecords({ _lt: { createdAt: last.next } });
        const billed = new Set(
            (await this.db.use(TenantBill).getRecords({ _eq: { periodStart: last.start } }, { projection: ["tenantId"] })).map((bill) => String(bill.tenantId)),
        );
        let issued = 0;
        for (const tenant of tenants) {
            if (billed.has(String(tenant.id))) continue;
            try {
                await this.issue(tenant, last.start, settings, now);
                issued++;
            } catch (err: unknown) {
                //-- issued meanwhile by another run (unique per company and month), or a failure retried next hour
                if ((err as { name?: unknown })?.name !== "QUERY_UNIQUE_CONSTRAINT") {
                    this.logger.error("Bill not issued", { tenantId: tenant.id, message: err instanceof Error ? err.message : String(err) });
                }
            }
        }
        return issued;
    }

    async issue(tenant: Tenant, monthStart: number, settings: SystemSetting | undefined, now: number) {
        const charges = await this.charges(tenant, monthStart, settings);
        const usage = await this.usageOf(tenant.id, monthStart);
        const ratio = settings?.QUOTE_RATIO ?? DEFAULT_QUOTE_RATIO;
        const subtotalCents = charges.totalCents - charges.vatCents;
        const amountQuote = Math.round((subtotalCents / 100) * ratio);
        const vatQuote = Math.round((amountQuote * charges.vatRate) / 100);
        const number = (await this.db.use(TenantBill).count({ _eq: { tenantId: tenant.id } })) + 1;
        const free = charges.totalCents <= 0;

        const bill = await this.db.use(TenantBill).createOne({
            tenantId: tenant.id,
            number,
            ...charges,
            status: free ? TenantBillStatus.PAID : TenantBillStatus.ISSUED,
            manaUsed: usage.total,
            currency: settings?.QUOTE_CURRENCY || "VND",
            amountQuote,
            vatQuote,
            totalQuote: amountQuote + vatQuote,
            issuedAt: now,
            dueAt: now + BILL_DUE_DAYS * DAY_MS,
            ...(free && { paidAt: now }),
        });
        this.logger.info("Bill issued", { tenantId: tenant.id, billId: bill.id, number, totalCents: charges.totalCents });
        if (!free) {
            await this.raise(tenant.id, `Bill #${number} is due: ${vnd(bill.totalQuote)} by ${shortDate(bill.dueAt)}`);
        }
        await this.realtime.publish(tenant.id, RealtimeEventType.BILLS);
        return bill;
    }

    private async remind(now: number) {
        const due = await this.db.use(TenantBill).getRecords({
            _and: [{ _eq: { status: TenantBillStatus.ISSUED, remindedAt: undefined } }, { _lte: { dueAt: now + REMIND_DAYS_LEFT * DAY_MS } }, { _gt: { dueAt: now } }],
        });
        for (const bill of due) {
            await this.db.use(TenantBill).updateById(bill.id, { remindedAt: now });
            await this.raise(bill.tenantId, `Bill #${bill.number} is due in ${REMIND_DAYS_LEFT} days; then agents stop and the company becomes read-only until it's paid`);
        }
        return due.length;
    }

    private async restrict(now: number) {
        const overdue = await this.db.use(TenantBill).getRecords({ _and: [{ _eq: { status: TenantBillStatus.ISSUED } }, { _lte: { dueAt: now } }] }, { projection: ["tenantId"] });
        let restricted = 0;
        for (const tenantId of new Set(overdue.map((bill) => String(bill.tenantId)))) {
            const tenant = await this.db.use(Tenant).getById(tenantId, { projection: ["id", "restrictedAt"] });
            if (!tenant || tenant.restrictedAt) continue;
            await this.db.use(Tenant).updateById(tenantId, { restrictedAt: now });
            await this.platformTokens.setCompanyBlocked(tenantId, true);
            await this.realtime.publish(tenantId, RealtimeEventType.RESTRICTION);
            this.logger.warn("Company restricted: bill overdue", { tenantId });
            restricted++;
        }
        return restricted;
    }

    //-- after a payment: the attention item closes when nothing is left to pay; the restriction lifts when nothing is overdue
    private async settle(tenantId: string, now = Date.now()) {
        const unpaid = await this.db.use(TenantBill).getRecords({ _eq: { tenantId, status: TenantBillStatus.ISSUED } }, { projection: ["dueAt"] });
        if (!unpaid.length) {
            const open = await this.db.use(Attention).getRecords({ _eq: { tenantId, kind: AttentionKind.BILL, state: AttentionState.OPEN } }, { projection: ["id"] });
            for (const item of open) await this.db.use(Attention).updateById(item.id, { state: AttentionState.DISMISSED });
            if (open.length) await this.realtime.publish(tenantId, RealtimeEventType.ATTENTION);
        }
        const tenant = await this.db.use(Tenant).getById(tenantId, { projection: ["id", "restrictedAt"] });
        if (tenant?.restrictedAt && !unpaid.some((bill) => bill.dueAt <= now)) {
            await this.db.use(Tenant).updateById(tenantId, clearable<Tenant>({ restrictedAt: null }));
            await this.platformTokens.setCompanyBlocked(tenantId, false);
            await this.realtime.publish(tenantId, RealtimeEventType.RESTRICTION);
            this.logger.info("Company restriction lifted", { tenantId });
        }
        await this.realtime.publish(tenantId, RealtimeEventType.BILLS);
    }

    //-- one open BILL item per company: raised again with the latest news
    private async raise(tenantId: string, title: string) {
        const open = await this.db.use(Attention).getOne({ _eq: { tenantId, kind: AttentionKind.BILL, state: AttentionState.OPEN } }, { projection: ["id"] });
        if (open) await this.db.use(Attention).updateById(open.id, { state: AttentionState.DISMISSED });
        await this.db.use(Attention).createOne({ tenantId, kind: AttentionKind.BILL, state: AttentionState.OPEN, title: title.slice(0, 256) });
        await this.realtime.publish(tenantId, RealtimeEventType.ATTENTION);
    }

    private async charges(tenant: Pick<Tenant, "id" | "createdAt">, monthStart: number, settings?: SystemSetting): Promise<Charges> {
        const setting = settings ?? (await this.settings.getSettings());
        const [counts, storageCents] = await Promise.all([this.tenants.countsByTenant([tenant.id], monthStart), this.memory.monthCents(tenant.id, monthStart)]);
        const count = counts.get(tenant.id)!;
        const { invoiceDay: _invoiceDay, ...prices } = this.tenants.prices(setting);
        const month = projectMonth({ now: monthStart, tenantCreatedAt: tenant.createdAt, memberPeriods: count.memberPeriods, computerPeriods: count.computerPeriods, ...prices, invoiceDay: 1 });
        const vatRate = setting?.VAT_RATE ?? DEFAULT_VAT_RATE;
        const subtotal = month.memberCents + month.computerCents + storageCents;
        const vatCents = Math.round((subtotal * vatRate) / 100);
        return {
            periodStart: month.start,
            periodEnd: month.end,
            members: month.members,
            memberDays: month.memberDays,
            memberCents: month.memberCents,
            computers: month.computers,
            computerDays: month.computerDays,
            computerCents: month.computerCents,
            storageCents,
            vatRate,
            vatCents,
            totalCents: subtotal + vatCents,
        };
    }

    private async running(tenant: Tenant, now: number, charges?: Charges, manaUsed?: number): Promise<BillSummary> {
        const month = monthOf(now);
        const [projected, used] = await Promise.all([charges ?? this.charges(tenant, month.start), manaUsed ?? this.usageOf(tenant.id, month.start).then((usage) => usage.total)]);
        return { periodStart: projected.periodStart, periodEnd: projected.periodEnd, state: BillState.IN_PROGRESS, totalCents: projected.totalCents, manaUsed: used };
    }

    private summary(bill: TenantBill, now: number): BillSummary {
        const state = billStateOf(bill, now);
        return {
            id: bill.id,
            number: bill.number,
            periodStart: bill.periodStart,
            periodEnd: bill.periodEnd,
            state,
            totalCents: bill.totalCents,
            manaUsed: bill.manaUsed,
            dueAt: bill.dueAt,
            ...(bill.paidAt && { paidAt: bill.paidAt }),
        };
    }

    private async usageOf(tenantId: string, monthStart: number) {
        return this.named(await this.usage.byAgent(tenantId, monthKey(monthStart)));
    }

    //-- what the agents report spending on the company's own keys (not billed)
    private async ownKeyUsageOf(tenantId: string, monthStart: number) {
        return (await this.named(await this.usage.ownKeyByAgent(tenantId, monthKey(monthStart)))).agents;
    }

    private async named(byAgent: Map<string, Record<AiUsagePart, number>>) {
        const ids = [...byAgent.keys()];
        const agents = ids.length ? await this.db.use(Agent).getByIds(ids, { projection: ["id", "name"] }) : [];
        const names = new Map(agents.map((agent) => [String(agent.id), agent.name]));
        const rows = ids.map((agentId) => {
            const parts = byAgent.get(agentId)!;
            return { agentId, name: names.get(agentId) || "Deleted agent", chat: parts.chat, task: parts.task, memory: parts.memory };
        });
        rows.sort((a, b) => b.chat + b.task + b.memory - (a.chat + a.task + a.memory));
        return { agents: rows, total: rows.reduce((sum, row) => sum + row.chat + row.task + row.memory, 0) };
    }

    private async boughtIn(tenantId: string, monthStart: number) {
        const month = monthOf(monthStart);
        const paid = await this.db.use(ManaPurchase).getRecords(
            { _and: [{ _eq: { tenantId, status: ManaPurchaseStatus.PAID } }, { _gte: { paidAt: month.start } }, { _lt: { paidAt: month.next } }] },
            { projection: ["mana"] },
        );
        return { manaBought: paid.reduce((sum, purchase) => sum + purchase.mana, 0), purchases: paid.length };
    }

    private async requireBill(tenantId: string, id: string) {
        const bill = await this.db.use(TenantBill).getById(id).catch(() => undefined);
        if (!bill || bill.tenantId !== tenantId) throw Errors.NOT_FOUND("Bill not found");
        return bill;
    }

    private paymentOf(bill: TenantBill, payout?: Awaited<ReturnType<BillingSetupService["linkedPayoutAccount"]>>): BillPayment {
        const qrUrl =
            bill.paymentRef && payout?.bankBin && payout.bankAccountNumber
                ? buildVietQrUrl({ bankBin: payout.bankBin, bankAccountNumber: payout.bankAccountNumber, amount: bill.totalQuote, memo: bill.paymentRef, accountName: payout.accountHolderName })
                : undefined;
        return {
            billId: bill.id,
            total: bill.totalQuote,
            currency: bill.currency,
            paymentRef: bill.paymentRef || "",
            ...(qrUrl && { qrUrl }),
            ...(payout?.bankName && { bankName: payout.bankName }),
            ...(payout?.bankAccountNumber && { bankAccountNumber: payout.bankAccountNumber }),
            ...(payout?.accountHolderName && { accountHolderName: payout.accountHolderName }),
            paid: bill.status === TenantBillStatus.PAID,
        };
    }
}
