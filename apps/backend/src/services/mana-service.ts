import { AbstractLogger, Register } from "@clairejs/core";
import { AbstractDbAdapter } from "@clairejs/orm";
import { AbstractService } from "@clairejs/server";
import { buildVietQrUrl } from "tamidi-payment-sdk/backend";

import {
    AiProvider,
    AiProviderType,
    DEFAULT_INVOICE_MANA_LINE,
    DEFAULT_QUOTE_RATIO,
    DEFAULT_VAT_RATE,
    invoiceManaLine,
    MANA_PACKS_USD,
    MANA_PER_USD,
    type ManaInfo,
    ManaPurchase,
    type ManaPurchaseInfo,
    ManaPurchaseStatus,
    manaQuote,
    type PayoutAccount,
    RealtimeEventType,
    type Tenant,
    Tenant as TenantModel,
} from "common";

import { Errors } from "../utils/errors";
import { BillingSetupService } from "./billing-setup-service";
import { LitellmError } from "./litellm-client";
import { PaymentGateway } from "./payment-gateway";
import { PlatformTokenService } from "./platform-token-service";
import { AgentWakeService } from "./realtime/agent-wake-service";
import { RealtimeEventService } from "./realtime/realtime-event-service";
import { SystemSettingService } from "./system-setting-service";
import { VatInvoiceService } from "./vat-invoice-service";

//-- a QR left unpaid this long is shown as expired; a transfer after that is still credited (the payment service
//-- keeps the reference)
const PURCHASE_TTL_MS = 24 * 60 * 60 * 1000;

//-- Mana packs bought by bank transfer (docs/platform-tokens-billing-plan.md §3.2). The company's mana bought is
//-- always the sum of its paid purchases, so applying a payment twice changes nothing.
@Register()
export class ManaService extends AbstractService {
    constructor(
        protected readonly db: AbstractDbAdapter,
        private readonly logger: AbstractLogger,
        private readonly gateway: PaymentGateway,
        private readonly billingSetup: BillingSetupService,
        private readonly settings: SystemSettingService,
        private readonly platformTokens: PlatformTokenService,
        private readonly realtime: RealtimeEventService,
        private readonly invoices: VatInvoiceService,
        private readonly wake: AgentWakeService,
    ) {
        super(db);
    }

    async info(tenant: Tenant): Promise<ManaInfo> {
        const [provider, payout, pricing] = await Promise.all([
            this.db.use(AiProvider).getOne({ _eq: { tenantId: tenant.id, type: AiProviderType.PLATFORM } }, { projection: ["id"] }),
            this.billingSetup.linkedPayoutAccount(),
            this.pricing(),
        ]);
        const manaBought = tenant.manaBought || 0;
        return {
            enabled: !!provider,
            manaBought,
            manaLeft: manaBought - (tenant.manaUsed || 0),
            paymentsOpen: !!payout && this.gateway.configured,
            currency: pricing.currency,
            vatRate: pricing.vatRate,
            packs: MANA_PACKS_USD.map((usd) => ({ usd, mana: usd * MANA_PER_USD, ...manaQuote(usd, pricing.quoteRatio, pricing.vatRate) })),
        };
    }

    //-- the owner asks for the balance now: mana used read from the company's spend on LiteLLM and saved, instead of
    //-- waiting for the hourly reconcile; open consoles hear it
    async refresh(tenant: Tenant): Promise<ManaInfo> {
        if (!this.platformTokens.configured) throw Errors.PLATFORM_TOKENS_UNAVAILABLE("Platform tokens aren't set up here");
        try {
            await this.platformTokens.refreshUsed(tenant.id);
        } catch (err: unknown) {
            if (!(err instanceof LitellmError)) throw err;
            this.logger.warn("Mana: usage not read from LiteLLM", { tenantId: tenant.id, message: err.message });
            throw Errors.PLATFORM_TOKENS_UNAVAILABLE("The balance can't be read right now; try again in a moment");
        }
        await this.realtime.publish(tenant.id, RealtimeEventType.MANA, {});
        const fresh = await this.db.use(TenantModel).getById(tenant.id);
        return await this.info(fresh || tenant);
    }

    async buy(tenant: Tenant, usd: number, userId: string): Promise<ManaPurchaseInfo> {
        if (!MANA_PACKS_USD.includes(usd)) {
            throw Errors.BAD_USER_INPUT(`Packs are $${MANA_PACKS_USD.join(", $")}`);
        }
        const provider = await this.db.use(AiProvider).getOne({ _eq: { tenantId: tenant.id, type: AiProviderType.PLATFORM } }, { projection: ["id"] });
        if (!provider) {
            throw Errors.BAD_USER_INPUT("Add Platform tokens to the AI providers first");
        }
        const payout = await this.billingSetup.linkedPayoutAccount();
        if (!payout?.paymentBankAccountId) {
            throw Errors.PAYMENT_NOT_CONFIGURED("Payments are not open yet");
        }

        const pricing = await this.pricing();
        const quote = manaQuote(usd, pricing.quoteRatio, pricing.vatRate);
        const payment = await this.gateway.call((client) =>
            client.createPayment({ bankAccountId: payout.paymentBankAccountId, amount: quote.total, beneficiary: payout.accountHolderName }),
        );

        const purchase = await this.db.use(ManaPurchase).createOne({
            tenantId: tenant.id,
            usd,
            mana: usd * MANA_PER_USD,
            amountQuote: quote.amount,
            vatRate: pricing.vatRate,
            vatQuote: quote.vat,
            totalQuote: quote.total,
            currency: pricing.currency,
            paymentRef: payment.paymentRef,
            status: ManaPurchaseStatus.PENDING,
            expiresAt: Date.now() + PURCHASE_TTL_MS,
            userId,
        });
        return this.toInfo(purchase, payout, payment.qrUrl);
    }

    async get(tenantId: string, id: string): Promise<ManaPurchaseInfo> {
        const purchase = await this.db.use(ManaPurchase).getOne({ _eq: { id, tenantId } });
        if (!purchase) {
            throw Errors.NOT_FOUND();
        }
        return this.toInfo(purchase, await this.billingSetup.linkedPayoutAccount());
    }

    //-- payment.paid: false when the reference isn't a mana purchase
    async applyPaid(paymentRef: string, paidAt?: number) {
        const purchase = await this.db.use(ManaPurchase).getOne({ _eq: { paymentRef } });
        if (!purchase) {
            return false;
        }
        if (purchase.status !== ManaPurchaseStatus.PAID) {
            const at = paidAt || Date.now();
            await this.db.use(ManaPurchase).updateById(purchase.id, { status: ManaPurchaseStatus.PAID, paidAt: at });
            this.logger.info("Mana purchase paid", { tenantId: purchase.tenantId, purchaseId: purchase.id, mana: purchase.mana });
            const settings = await this.settings.getSettings();
            await this.invoices.issueFor({
                refId: `mana-${purchase.id}`,
                tenantId: purchase.tenantId,
                lines: [{ description: invoiceManaLine(settings?.INVOICE_MANA_LINE || DEFAULT_INVOICE_MANA_LINE, purchase.usd), quantity: 1, grossLineTotal: purchase.amountQuote }],
                vatRate: purchase.vatRate,
                invoiceDate: at,
            });
        }
        await this.recount(purchase.tenantId);
        await this.sync(purchase.tenantId);
        return true;
    }

    //-- the admin found the transfer in the bank (an unmatched memo, or one past its time): credited like payment.paid
    async accept(id: string, admin: string) {
        const purchase = await this.db.use(ManaPurchase).getById(id).catch(() => undefined);
        if (!purchase) throw Errors.NOT_FOUND("Payment not found");
        if (purchase.status === ManaPurchaseStatus.PAID) throw Errors.BAD_USER_INPUT("Already paid");
        await this.db.use(ManaPurchase).updateById(purchase.id, { acceptedBy: admin.slice(0, 256) });
        await this.applyPaid(purchase.paymentRef);
    }

    //-- the team's budget on LiteLLM follows mana bought; a purchase not yet synced is retried by the job
    async sync(tenantId: string) {
        const tenant = await this.db.use(TenantModel).getById(tenantId, { projection: ["id", "manaBought"] });
        if (!tenant) return;
        //-- no platform LiteLLM on this server (local, e2e): nothing to sync; the job syncs once it's set up
        if (!this.platformTokens.configured) {
            await this.realtime.publish(tenantId, RealtimeEventType.MANA, {});
            return;
        }
        try {
            await this.platformTokens.syncBudget(tenant);
            await this.db.use(ManaPurchase).updateMany({ _eq: { tenantId, status: ManaPurchaseStatus.PAID, syncedAt: undefined } }, { syncedAt: Date.now() });
            await this.platformTokens.refreshUsed(tenantId);
        } catch (err: unknown) {
            if (!(err instanceof LitellmError)) throw err;
            this.logger.warn("Mana: LiteLLM budget not synced; retried by the job", { tenantId, message: err.message });
        }
        await this.realtime.publish(tenantId, RealtimeEventType.MANA, {});
    }

    //-- every 10 minutes: paid purchases LiteLLM doesn't know yet; QRs past their time shown as expired
    async sweep() {
        const unsynced = await this.db.use(ManaPurchase).getRecords({ _eq: { status: ManaPurchaseStatus.PAID, syncedAt: undefined } }, { projection: ["tenantId"] });
        for (const tenantId of new Set(unsynced.map((purchase) => purchase.tenantId))) {
            await this.sync(tenantId);
        }
        await this.db.use(ManaPurchase).updateMany({ _and: [{ _eq: { status: ManaPurchaseStatus.PENDING } }, { _lt: { expiresAt: Date.now() } }] }, { status: ManaPurchaseStatus.EXPIRED });
        return unsynced.length;
    }

    private async recount(tenantId: string) {
        const paid = await this.db.use(ManaPurchase).getRecords({ _eq: { tenantId, status: ManaPurchaseStatus.PAID } }, { projection: ["mana"] });
        await this.db.use(TenantModel).updateById(tenantId, { manaBought: paid.reduce((sum, purchase) => sum + purchase.mana, 0) });
        //-- the agents' config carries what was bought: an agent out of credit goes on at once
        await this.wake.configChanged({ tenantId });
    }

    private async pricing() {
        const settings = await this.settings.getSettings();
        return {
            currency: settings?.QUOTE_CURRENCY || "VND",
            quoteRatio: settings?.QUOTE_RATIO ?? DEFAULT_QUOTE_RATIO,
            vatRate: settings?.VAT_RATE ?? DEFAULT_VAT_RATE,
        };
    }

    private toInfo(purchase: ManaPurchase, payout?: PayoutAccount, qrUrl?: string): ManaPurchaseInfo {
        const qr =
            qrUrl ||
            (payout?.bankBin && payout.bankAccountNumber
                ? buildVietQrUrl({ bankBin: payout.bankBin, bankAccountNumber: payout.bankAccountNumber, amount: purchase.totalQuote, memo: purchase.paymentRef, accountName: payout.accountHolderName })
                : undefined);
        return {
            id: purchase.id,
            usd: purchase.usd,
            mana: purchase.mana,
            status: purchase.status,
            amount: purchase.amountQuote,
            vat: purchase.vatQuote,
            total: purchase.totalQuote,
            currency: purchase.currency,
            paymentRef: purchase.paymentRef,
            ...(qr && { qrUrl: qr }),
            ...(payout?.bankName && { bankName: payout.bankName }),
            ...(payout?.bankAccountNumber && { bankAccountNumber: payout.bankAccountNumber }),
            ...(payout?.accountHolderName && { accountHolderName: payout.accountHolderName }),
            expiresAt: purchase.expiresAt,
            ...(purchase.paidAt && { paidAt: purchase.paidAt }),
        };
    }
}
