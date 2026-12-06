import { config } from "../../config/config";

//-- Scheduled jobs (Claire jobs, as in myshop-v2). POST /job syncs the cron schedules to CRON_JOBS.
//-- TODO: monthly billing (close the month, prorate member/computer charges, add the platform storage charge from
//-- MemoryUsage, issue invoices), re-driving dead-lettered messages.

//-- silent computers go OFFLINE, unused registration tokens expire (docs/computer-registration.md §8)
export const COMPUTER_SWEEP_JOB = "COMPUTER_SWEEP_JOB";

//-- platform storage measured per company and agent (design/memory-settings-plan.md §5)
export const MEMORY_USAGE_JOB = "MEMORY_USAGE_JOB";

//-- platform storage of agents deleted more than 90 days ago is deleted
export const MEMORY_RETENTION_JOB = "MEMORY_RETENTION_JOB";

//-- storage switches continue copying (design/memory-settings-plan.md §9)
export const MEMORY_MOVE_JOB = "MEMORY_MOVE_JOB";

//-- tasks are never lost: expired leases come back, ready tasks keep a live pointer (design/agent-runtime-design.md §3.3)
export const TASK_SWEEP_JOB = "TASK_SWEEP_JOB";

//-- the platform LiteLLM is set to match the platform's records: teams, budgets, agent keys, mana used
//-- (docs/platform-tokens-billing-plan.md §2)
export const PLATFORM_TOKENS_RECONCILE_JOB = "PLATFORM_TOKENS_RECONCILE_JOB";

//-- paid mana purchases reach the LiteLLM budget; unpaid QRs expire (docs/platform-tokens-billing-plan.md §3.2)
export const MANA_SWEEP_JOB = "MANA_SWEEP_JOB";

//-- Platform tokens usage per agent and part, read from LiteLLM (yesterday and today)
export const AI_USAGE_JOB = "AI_USAGE_JOB";

//-- monthly bills: issued on INVOICE_DAY, reminded, restricted 7 days after issue while unpaid; VAT invoices retried
//-- (docs/platform-tokens-billing-plan.md §3.5, §3.6)
export const BILLS_JOB = "BILLS_JOB";

//-- every run is a Lambda call: nothing runs more often than every 10 minutes
export const CRON_JOBS = [
    { jobName: COMPUTER_SWEEP_JOB, cron: "*/15 * * * *" },
    { jobName: MEMORY_USAGE_JOB, cron: "15 0 * * *" },
    { jobName: MEMORY_RETENTION_JOB, cron: "45 0 * * *" },
    { jobName: MEMORY_MOVE_JOB, cron: "*/15 * * * *" },
    { jobName: TASK_SWEEP_JOB, cron: config.TASK_SWEEP_CRON || "*/10 * * * *" },
    { jobName: PLATFORM_TOKENS_RECONCILE_JOB, cron: "5 * * * *" },
    { jobName: MANA_SWEEP_JOB, cron: "*/10 * * * *" },
    { jobName: AI_USAGE_JOB, cron: "25 * * * *" },
    { jobName: BILLS_JOB, cron: "35 * * * *" },
];
