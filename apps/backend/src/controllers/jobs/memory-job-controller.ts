import { AbstractLogger, Register } from "@clairejs/core";
import { AbstractDbAdapter } from "@clairejs/orm";
import { type AbstractJob, AbstractJobController, Job } from "@clairejs/server";

import { MemoryService } from "../../services/memory-service";

import { MEMORY_RETENTION_JOB, MEMORY_USAGE_JOB } from "./index";

@Register()
export class MemoryJobController extends AbstractJobController {
    constructor(
        protected readonly db: AbstractDbAdapter,
        protected readonly logger: AbstractLogger,
        private readonly memoryService: MemoryService,
    ) {
        super(db);
    }

    @Job(MEMORY_USAGE_JOB)
    async usage(job: AbstractJob) {
        const measured = await this.memoryService.measureUsage();
        this.logger.debug(`${MEMORY_USAGE_JOB} executed, ${measured} companies measured`, job.id);
    }

    @Job(MEMORY_RETENTION_JOB)
    async retention(job: AbstractJob) {
        const purged = await this.memoryService.purgeExpired();
        this.logger.debug(`${MEMORY_RETENTION_JOB} executed, ${purged} agent folders deleted`, job.id);
    }
}
