//-- Scheduled jobs. The backend creates its own EventBridge Scheduler schedules (role from the cdk
//-- JobSchedulerStack); each schedule invokes this Lambda with `{ job }`.
export type JobName = "sweeper" | "billing";

export interface JobEvent {
    job: JobName;
}

export function isJobEvent(event: unknown): event is JobEvent {
    return typeof event === "object" && event !== null && "job" in event;
}

export async function runJob({ job }: JobEvent): Promise<{ job: JobName; status: string }> {
    switch (job) {
        case "sweeper":
            //-- TODO: expire leases, flag silent computers, re-drive stuck messages
            return { job, status: "noop" };
        case "billing":
            //-- TODO: close the month, prorate member/computer charges, issue invoices
            return { job, status: "noop" };
        default:
            throw new Error(`Unknown job: ${job satisfies never}`);
    }
}
