import { AbstractLogger, Register } from "@clairejs/core";
import { AbstractDbAdapter } from "@clairejs/orm";
import { type AbstractJob, AbstractJobController, Job } from "@clairejs/server";

import { ManaService } from "../../services/mana-service";
import { PlatformTokenService } from "../../services/platform-token-service";

import { MANA_SWEEP_JOB, PLATFORM_TOKENS_RECONCILE_JOB } from "./index";

//-- Platform tokens and billing (docs/platform-tokens-billing-plan.md)
@Register()
export class BillingJobController extends AbstractJobController {
    constructor(
        protected readonly db: AbstractDbAdapter,
        protected readonly logger: AbstractLogger,
        private readonly platformTokens: PlatformTokenService,
        private readonly mana: ManaService,
    ) {
        super(db);
    }

    @Job(PLATFORM_TOKENS_RECONCILE_JOB)
    async reconcile(job: AbstractJob) {
        await this.platformTokens.reconcile();
        this.logger.debug(`${PLATFORM_TOKENS_RECONCILE_JOB} executed`, job.id);
    }

    @Job(MANA_SWEEP_JOB)
    async manaSweep(job: AbstractJob) {
        const synced = await this.mana.sweep();
        synced && this.logger.debug(`${MANA_SWEEP_JOB} executed, ${synced} purchases synced`, job.id);
    }
}
