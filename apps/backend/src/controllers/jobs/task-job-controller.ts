import { AbstractLogger, Register } from "@clairejs/core";
import { AbstractDbAdapter } from "@clairejs/orm";
import { type AbstractJob, AbstractJobController, Job } from "@clairejs/server";

import { AgentLoopService } from "../../services/agent-loop-service";

import { TASK_SWEEP_JOB } from "./index";

@Register()
export class TaskJobController extends AbstractJobController {
    constructor(
        protected readonly db: AbstractDbAdapter,
        protected readonly logger: AbstractLogger,
        private readonly loop: AgentLoopService,
    ) {
        super(db);
    }

    @Job(TASK_SWEEP_JOB)
    async sweep(job: AbstractJob) {
        const { expired, requeued, redelivered } = await this.loop.sweep(Date.now());
        this.logger.debug(`${TASK_SWEEP_JOB} executed, ${expired} leases expired, ${requeued} requeued, ${redelivered} redelivered`, job.id);
    }
}
