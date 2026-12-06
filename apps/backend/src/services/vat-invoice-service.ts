import { AbstractLogger, AbstractModel, Column, Enum, Index, Model, Register } from "@clairejs/core";
import { AbstractDbAdapter } from "@clairejs/orm";
import { AbstractService } from "@clairejs/server";
import { VatInvoiceOutcomeKind, type VatLineInput } from "tamidi-payment-sdk/backend";

import { Tenant, User } from "common";

import { BillingSetupService } from "./billing-setup-service";
import { SystemSettingService } from "./system-setting-service";

export enum IssuedInvoiceStatus {
    PENDING = "PENDING", //-- not issued yet (no provider account, or a retryable failure)
    ISSUED = "ISSUED",
    PUSHED = "PUSHED", //-- a draft the admin signs in the provider's site
    FAILED = "FAILED", //-- refused for good: the admin issues it by hand
}

//-- The VAT e-invoice of a paid mana purchase or bill (backend-only). refId is also the provider's RefID, so a retry
//-- of the same invoice is recognised as a duplicate.
@Model()
@Index([["refId", 1]], { unique: true })
@Index([["status", 1]])
export class IssuedInvoice extends AbstractModel {
    @Column({ isRequired: true, description: "mana-<purchase id> or bill-<bill id>", textLength: 64 })
    refId!: string;

    @Column({ isRequired: true })
    tenantId!: string;

    @Column({ isRequired: true, ...Enum(IssuedInvoiceStatus) })
    status!: IssuedInvoiceStatus;

    @Column({ isRequired: true, description: "What the invoice says, kept for retries", textLength: 4096 })
    lines!: VatLineInput[];

    @Column({ isRequired: true, floating: true })
    vatRate!: number;

    @Column({ isRequired: true, isTimestamp: true })
    invoiceDate!: number;

    @Column({ isRequired: true })
    attempts!: number;

    @Column({ textLength: 32 })
    invSeries?: string;

    @Column({ textLength: 32 })
    invNo?: string;

    @Column({ textLength: 64 })
    lookupCode?: string;

    @Column({ textLength: 128 })
    transactionId?: string;

    @Column({ textLength: 1024 })
    lastError?: string;
}

const MAX_ATTEMPTS = 8;

@Register()
export class VatInvoiceService extends AbstractService {
    constructor(
        protected readonly db: AbstractDbAdapter,
        private readonly logger: AbstractLogger,
        private readonly billingSetup: BillingSetupService,
        private readonly systemSettings: SystemSettingService,
    ) {
        super(db);
    }

    //-- recorded once per payment, then issued (now, or by the retry job); never throws
    async issueFor(input: { refId: string; tenantId: string; lines: VatLineInput[]; vatRate: number; invoiceDate: number }) {
        try {
            const existing = await this.db.use(IssuedInvoice).getOne({ _eq: { refId: input.refId } });
            const record = existing || (await this.db.use(IssuedInvoice).createOne({ ...input, status: IssuedInvoiceStatus.PENDING, attempts: 0 }));
            if (record.status === IssuedInvoiceStatus.PENDING) await this.attempt(record);
        } catch (err: unknown) {
            this.logger.warn("VAT invoice not issued yet; retried by the job", { refId: input.refId, message: err instanceof Error ? err.message : String(err) });
        }
    }

    //-- hourly: pending ones (the provider account may have been set up since)
    async retry() {
        const pending = await this.db.use(IssuedInvoice).getRecords({ _and: [{ _eq: { status: IssuedInvoiceStatus.PENDING } }, { _lt: { attempts: MAX_ATTEMPTS } }] }, { limit: 50 });
        for (const record of pending) {
            await this.attempt(record).catch((err: unknown) => this.logger.warn("VAT invoice retry failed", { refId: record.refId, message: err instanceof Error ? err.message : String(err) }));
        }
        return pending.length;
    }

    private async attempt(record: IssuedInvoice) {
        const tenant = await this.db.use(Tenant).getById(record.tenantId, { projection: ["ownerId", "invoiceName", "invoiceAddress", "invoiceTaxCode"] });
        const settings = await this.systemSettings.getSettings();
        const owner = tenant?.ownerId ? await this.db.use(User).getById(tenant.ownerId, { projection: ["email"] }) : undefined;
        const outcome = await this.billingSetup.issueInvoice({
            refId: record.refId,
            //-- the invoice info the tenant owner set (legal name, address, tax code); without it the admin's default
            //-- buyer name, never the company name. The owner's email for the invoice mail.
            buyer: {
                name: tenant?.invoiceName || settings?.INVOICE_BUYER_NAME || undefined,
                ...(tenant?.invoiceAddress && { address: tenant.invoiceAddress }),
                ...(tenant?.invoiceTaxCode && { taxCode: tenant.invoiceTaxCode }),
                ...(owner?.email && { email: owner.email }),
            },
            lines: record.lines,
            vatRate: record.vatRate,
            invoiceDate: record.invoiceDate,
        });
        if (!outcome) return; //-- no provider account yet: stays pending, without counting an attempt

        const attempts = record.attempts + 1;
        if (outcome.kind === VatInvoiceOutcomeKind.ISSUED || outcome.kind === VatInvoiceOutcomeKind.PUSHED) {
            await this.db.use(IssuedInvoice).updateById(record.id, {
                status: outcome.kind === VatInvoiceOutcomeKind.ISSUED ? IssuedInvoiceStatus.ISSUED : IssuedInvoiceStatus.PUSHED,
                attempts,
                ...(outcome.invSeries && { invSeries: outcome.invSeries }),
                ...(outcome.invNo && { invNo: outcome.invNo }),
                ...(outcome.lookupCode && { lookupCode: outcome.lookupCode }),
                ...(outcome.transactionId && { transactionId: outcome.transactionId }),
            });
            this.logger.info("VAT invoice issued", { refId: record.refId, kind: outcome.kind, invNo: outcome.invNo });
            return;
        }
        const failed = !outcome.retryable || attempts >= MAX_ATTEMPTS;
        await this.db.use(IssuedInvoice).updateById(record.id, {
            status: failed ? IssuedInvoiceStatus.FAILED : IssuedInvoiceStatus.PENDING,
            attempts,
            lastError: `${outcome.errorCode || ""} ${outcome.errorMessage || ""}`.trim().slice(0, 1024),
        });
        (failed ? this.logger.error : this.logger.warn).call(this.logger, "VAT invoice refused", { refId: record.refId, code: outcome.errorCode, message: outcome.errorMessage });
    }
}
