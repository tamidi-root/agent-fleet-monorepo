import { AbstractLogger, Register } from "@clairejs/core";
import { AbstractDbAdapter } from "@clairejs/orm";
import { type AbstractJob, AbstractJobController, Job } from "@clairejs/server";

import { ComputerService } from "../../services/computer-service";

import { COMPUTER_SWEEP_JOB } from "./index";

@Register()
export class ComputerJobController extends AbstractJobController {
    constructor(
        protected readonly db: AbstractDbAdapter,
        protected readonly logger: AbstractLogger,
        private readonly computerService: ComputerService,
    ) {
        super(db);
    }

    @Job(COMPUTER_SWEEP_JOB)
    async sweep(job: AbstractJob) {
        const { expired } = await this.computerService.sweep(Date.now());
        this.logger.debug(`${COMPUTER_SWEEP_JOB} executed, ${expired} expired`, job.id);
    }
}
