import { Index, Model, Register } from "@clairejs/core";
import { AbstractDbAdapter } from "@clairejs/orm";
import { AbstractJobModel, DefaultJobRepository } from "@clairejs/server";

//-- Scheduled jobs (Claire jobs, as in myshop-v2): the job scheduler keeps them here.
@Model()
@Index([["jobName", 1]])
export class Job extends AbstractJobModel {}

@Register()
export class CronJobRepo extends DefaultJobRepository<Job> {
    constructor(protected readonly db: AbstractDbAdapter) {
        super(Job, db);
    }
}
