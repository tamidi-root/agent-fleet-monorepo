import { AbstractDbAdapter } from "@clairejs/orm";
import { AbstractHttpController, AbstractJobScheduler, Controller, Get, Post, PublicAccess, ResponseBuilder } from "@clairejs/server";

import { env } from "../config/config";
import { CronJobRepo } from "../services/job-repo";
import { CRON_JOBS } from "./jobs";

@Controller()
export class SystemController extends AbstractHttpController {
    constructor(
        protected readonly db: AbstractDbAdapter,
        protected readonly cronJobRepo: CronJobRepo,
        protected readonly jobScheduler: AbstractJobScheduler,
    ) {
        super(db);
    }

    @PublicAccess()
    @Get("/health")
    async health() {
        return ResponseBuilder.json({ service: "api", env, status: "ok" }).get();
    }

    //-- provider webhooks (slack, github, mail, ...) land under /hooks/*: verify, normalize to
    //-- `NormalizedEvent`, deliver to the agent
    @PublicAccess()
    @Get("/hooks/health")
    async hooksHealth() {
        return ResponseBuilder.json({ service: "hooks", status: "ok" }).get();
    }

    //-- Syncs the cron schedules to CRON_JOBS (as in myshop-v2). Idempotent; the deploy workflow calls it after
    //-- each backend deploy, and locally once after `yarn backend`.
    @PublicAccess()
    @Post("/job")
    async syncCronJobs() {
        for (const desiredJob of CRON_JOBS) {
            const currentJobs = await this.cronJobRepo.getJobs({ _eq: { jobName: desiredJob.jobName } });
            const activeJob = currentJobs.find((job) => !job.disabled && job.cron === desiredJob.cron);

            if (activeJob) {
                continue;
            }

            await Promise.all(currentJobs.map((job) => this.jobScheduler.disableJob(job.id).catch(() => undefined)));
            await this.jobScheduler.scheduleJob({
                jobName: desiredJob.jobName,
                cron: desiredJob.cron,
                maxRetry: 1,
                retryDelayMs: 60 * 1000,
            });
        }

        return ResponseBuilder.json({ success: true, jobs: CRON_JOBS }).get();
    }
}
