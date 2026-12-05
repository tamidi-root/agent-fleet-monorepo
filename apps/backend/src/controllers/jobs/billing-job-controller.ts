import { AbstractLogger, Register } from "@clairejs/core";
import { AbstractDbAdapter } from "@clairejs/orm";
import { type AbstractJob, AbstractJobController, Job } from "@clairejs/server";

import { AiUsageService } from "../../services/ai-usage-service";
import { BillService } from "../../services/bill-service";
import { ManaService } from "../../services/mana-service";
import { PlatformCatalogService } from "../../services/platform-catalog-service";
import { PlatformTokenService } from "../../services/platform-token-service";
import { VatInvoiceService } from "../../services/vat-invoice-service";

import { AI_USAGE_JOB, BILLS_JOB, MANA_SWEEP_JOB, PLATFORM_TOKENS_RECONCILE_JOB } from "./index";

//-- Platform tokens and billing (docs/platform-tokens-billing-plan.md)
@Register()
export class BillingJobController extends AbstractJobController {
    constructor(
        protected readonly db: AbstractDbAdapter,
        protected readonly logger: AbstractLogger,
        private readonly platformTokens: PlatformTokenService,
        private readonly mana: ManaService,
        private readonly catalog: PlatformCatalogService,
        private readonly usage: AiUsageService,
        private readonly bills: BillService,
        private readonly invoices: VatInvoiceService,
    ) {
        super(db);
    }

    @Job(PLATFORM_TOKENS_RECONCILE_JOB)
    async reconcile(job: AbstractJob) {
        await this.catalog.syncMargin();
        await this.platformTokens.reconcile();
        this.logger.debug(`${PLATFORM_TOKENS_RECONCILE_JOB} executed`, job.id);
    }

    @Job(MANA_SWEEP_JOB)
    async manaSweep(job: AbstractJob) {
        const synced = await this.mana.sweep();
        synced && this.logger.debug(`${MANA_SWEEP_JOB} executed, ${synced} purchases synced`, job.id);
    }

    @Job(AI_USAGE_JOB)
    async aiUsage(job: AbstractJob) {
        const rows = await this.usage.readRecent();
        this.logger.debug(`${AI_USAGE_JOB} executed, ${rows} rows`, job.id);
    }

    @Job(BILLS_JOB)
    async billsRun(job: AbstractJob) {
        const result = await this.bills.run();
        const invoices = await this.invoices.retry();
        this.logger.debug(`${BILLS_JOB} executed`, { ...result, invoices, jobId: job.id });
    }
}
