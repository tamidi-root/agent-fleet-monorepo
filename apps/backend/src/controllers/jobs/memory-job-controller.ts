import { AbstractLogger, Register } from "@clairejs/core";
import { AbstractDbAdapter } from "@clairejs/orm";
import { type AbstractJob, AbstractJobController, Job } from "@clairejs/server";

import { MemoryMoveService } from "../../services/memory-move-service";
import { MemoryService } from "../../services/memory-service";

import { MEMORY_MOVE_JOB, MEMORY_RETENTION_JOB, MEMORY_USAGE_JOB } from "./index";

@Register()
export class MemoryJobController extends AbstractJobController {
    constructor(
        protected readonly db: AbstractDbAdapter,
        protected readonly logger: AbstractLogger,
        private readonly memoryService: MemoryService,
        private readonly moveService: MemoryMoveService,
    ) {
        super(db);
    }

    @Job(MEMORY_USAGE_JOB)
    async usage(job: AbstractJob) {
        const measured = await this.memoryService.measureUsage();
        this.logger.debug(`${MEMORY_USAGE_JOB} executed, ${measured} companies measured`, job.id);
    }

    @Job(MEMORY_MOVE_JOB)
    async move(job: AbstractJob) {
        const moves = await this.moveService.runAll();
        moves && this.logger.debug(`${MEMORY_MOVE_JOB} executed, ${moves} switches copying`, job.id);
    }

    @Job(MEMORY_RETENTION_JOB)
    async retention(job: AbstractJob) {
        const purged = await this.memoryService.purgeExpired();
        this.logger.debug(`${MEMORY_RETENTION_JOB} executed, ${purged} agent folders deleted`, job.id);
    }
}
