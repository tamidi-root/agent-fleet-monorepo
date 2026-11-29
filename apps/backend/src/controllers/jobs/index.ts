//-- Scheduled jobs (Claire jobs, as in myshop-v2). POST /job syncs the cron schedules to CRON_JOBS.
//-- TODO: monthly billing (close the month, prorate member/computer charges, issue invoices), lease expiry,
//-- re-driving stuck messages.

//-- silent computers go OFFLINE, unused registration tokens expire (docs/computer-registration.md §8)
export const COMPUTER_SWEEP_JOB = "COMPUTER_SWEEP_JOB";

export const CRON_JOBS = [{ jobName: COMPUTER_SWEEP_JOB, cron: "* * * * *" }];
