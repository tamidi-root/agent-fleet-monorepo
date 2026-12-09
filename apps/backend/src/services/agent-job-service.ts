import { getServiceProvider, Register } from "@clairejs/core";
import { AbstractDbAdapter, type ITransaction } from "@clairejs/orm";
import { AbstractService } from "@clairejs/server";

import {
    Agent,
    AgentJob,
    type AgentJobGiver,
    AgentStatus,
    type CreateAgentJobBody,
    type Envelope,
    cronProblem,
    isTimeZone,
    type RuntimeAgentJob,
    type RuntimeAgentJobsResponse,
    TaskStatus,
    Task,
    TenantMember,
    type UpdateAgentJobBody,
} from "common";

import type { AgentCaller } from "./agent-loop-service";
import { AgentWakeService } from "./realtime/agent-wake-service";
import { Errors } from "../utils/errors";
import { isSealed } from "./connector-service";
import { clearable } from "./project-service";

//-- an agent's jobs in all (each run is a model turn on the company's key)
export const MAX_AGENT_JOBS = 50;
//-- a run is for a slot that has come: a little slack for the computer's clock
const SLOT_AHEAD_MS = 60_000;
//-- a check job (one for a task) is off this long after it was set (docs/agent-git-access-plan.md §3.3)
export const TASK_JOB_TTL_MS = 24 * 3600 * 1000;

//-- a job's version bump: a time, not a counter (it only goes up, and two changes at once can't write the same value back)
const nextJobsVersion = (agent: Pick<Agent, "jobsVersion">) => Math.max(Date.now(), (agent.jobsVersion || 0) + 1);

//-- The check jobs of a task go when the task ends (done, failed) or is reopened: its agent's computers hear of it once
//-- the change is committed. Called wherever a task's status moves there.
export const endTaskJobs = async (db: AbstractDbAdapter, taskId: string, tx?: ITransaction) => {
    const jobs = await db.use(AgentJob, tx).getRecords({ _eq: { taskId } }, { projection: ["id", "agentId"] });
    if (!jobs.length) return;
    await db.use(AgentJob, tx).deleteMany({ _eq: { taskId } });
    const agentIds = [...new Set(jobs.map((job) => job.agentId))];
    for (const agentId of agentIds) {
        const agent = await db.use(Agent, tx).getOne({ _eq: { id: agentId } }, { projection: ["id", "jobsVersion"] });
        if (agent) await db.use(Agent, tx).updateById(agent.id, { jobsVersion: nextJobsVersion(agent) } as Partial<Agent>);
    }
    //-- best effort, as every wake signal: the agents' config poll is the fallback
    const signal = async () => {
        try {
            await getServiceProvider().getInjector().resolveOptional(AgentWakeService)?.configChanged({ agentIds });
        } catch {
            //-- no wake service here
        }
    };
    if (typeof tx?.commit !== "function") {
        await signal();
        return;
    }
    //-- after the commit of the transaction this write is in (as RealtimeEventService.publish)
    const commit = tx.commit.bind(tx);
    tx.commit = async () => {
        await commit();
        await signal();
    };
};

export const jobInfo = (job: AgentJob): RuntimeAgentJob => ({
    id: job.id,
    cron: job.cron,
    timezone: job.timezone,
    giver: job.giver,
    content: job.content,
    enabled: job.enabled,
    ...(job.once && { once: true }),
    ...(job.taskId && { taskId: job.taskId }),
    ...(job.expiresAt && { expiresAt: job.expiresAt }),
    ...(job.lastRunAt && { lastRunAt: job.lastRunAt }),
    ...(job.state && { state: job.state }),
    createdAt: job.createdAt,
});

//-- Agent jobs (docs/agent-jobs-plan.md): the platform keeps them, durably, and runs nothing; the agent's computer
//-- schedules them. Every call is the agent's own, on its own jobs.
@Register()
export class AgentJobService extends AbstractService {
    constructor(protected readonly db: AbstractDbAdapter) {
        super(db);
    }

    async list({ agent }: AgentCaller, now = Date.now()): Promise<RuntimeAgentJobsResponse> {
        const jobs = await this.db.use(AgentJob).getRecords({ _eq: { agentId: agent.id } }, { order: [{ createdAt: "asc" }] });
        //-- a check job past its time is turned off
        const expired = jobs.filter((job) => job.enabled && job.expiresAt && job.expiresAt <= now);
        for (const job of expired) {
            await this.db.use(AgentJob).updateById(job.id, { enabled: false });
            job.enabled = false;
        }
        const version = expired.length ? await this.changed(agent) : agent.jobsVersion || 0;
        return { version, jobs: jobs.map(jobInfo) };
    }

    async create({ agent, tenant }: AgentCaller, body: CreateAgentJobBody, tx: ITransaction, now = Date.now()): Promise<RuntimeAgentJob> {
        this.checkSchedule(body.cron, body.timezone);
        //-- a check job: for a task of this agent's own, still open, and off a day after it was set
        if (body.taskId !== undefined) {
            const task = await this.db.use(Task, tx).getOne({ _eq: { id: body.taskId, tenantId: tenant.id } }, { projection: ["id", "ownerAgentId", "status"] });
            if (!task || task.ownerAgentId !== agent.id) throw Errors.BAD_USER_INPUT("A job serves a task of your own");
            if (task.status === TaskStatus.DONE || task.status === TaskStatus.FAILED) throw Errors.BAD_USER_INPUT("That task has ended");
        }
        const count = await this.db.use(AgentJob, tx).count({ _eq: { agentId: agent.id } });
        if (count >= MAX_AGENT_JOBS) throw Errors.BAD_USER_INPUT(`An agent has at most ${MAX_AGENT_JOBS} jobs: cancel one first`);
        const giver = await this.checkGiver(tenant.id, tenant.ownerId, body.giver, tx);
        const job = await this.db
            .use(AgentJob, tx)
            .createOne({
                tenantId: tenant.id,
                agentId: agent.id,
                cron: body.cron.trim(),
                timezone: body.timezone,
                giver,
                content: body.content,
                enabled: true,
                ...(body.once && { once: true }),
                ...(body.taskId && { taskId: body.taskId, expiresAt: now + TASK_JOB_TTL_MS }),
            });
        await this.changed(agent, tx);
        return jobInfo(job);
    }

    async update({ agent }: AgentCaller, id: string, body: UpdateAgentJobBody, tx: ITransaction): Promise<RuntimeAgentJob> {
        const job = await this.own(agent, id, tx);
        const cron = body.cron?.trim() ?? job.cron;
        const timezone = body.timezone ?? job.timezone;
        this.checkSchedule(cron, timezone);
        const update: Partial<AgentJob> = {
            cron,
            timezone,
            ...(body.enabled !== undefined && { enabled: body.enabled }),
            ...(body.content && { content: body.content }),
        };
        await this.db.use(AgentJob, tx).updateById(job.id, update);
        await this.changed(agent, tx);
        return jobInfo({ ...job, ...update } as AgentJob);
    }

    //-- what a run leaves for the next one: replaced whole, and the jobs' version stays (nothing to fetch again)
    async saveState({ agent }: AgentCaller, id: string, state: Envelope, tx: ITransaction): Promise<void> {
        if (!isSealed(state)) throw Errors.BAD_USER_INPUT("The state comes sealed");
        const job = await this.own(agent, id, tx);
        await this.db.use(AgentJob, tx).updateById(job.id, clearable<AgentJob>({ state: null }));
        await this.db.use(AgentJob, tx).updateById(job.id, { state });
    }

    async remove({ agent }: AgentCaller, id: string, tx: ITransaction): Promise<void> {
        const job = await this.own(agent, id, tx);
        await this.db.use(AgentJob, tx).deleteById(job.id);
        await this.changed(agent, tx);
    }

    //-- "Mark run": the slot is taken only if no later or equal slot was run, so two computers (an agent being moved)
    //-- never both run it, and a restart never runs it again.
    async run({ agent }: AgentCaller, id: string, slot: number, now = Date.now()): Promise<boolean> {
        if (slot > now + SLOT_AHEAD_MS) throw Errors.BAD_USER_INPUT("That slot hasn't come yet");
        //-- a check job past its time: turned off, not run
        const current = await this.own(agent, id);
        if (current.expiresAt && current.expiresAt <= now) {
            if (current.enabled) {
                await this.db.use(AgentJob).updateById(current.id, { enabled: false });
                await this.changed(agent);
            }
            return false;
        }
        const taken = await this.db
            .use(AgentJob)
            .updateOne({ _and: [{ _eq: { id, agentId: agent.id, enabled: true } }, { _or: [{ _eq: { lastRunAt: undefined } }, { _lt: { lastRunAt: slot } }] }] }, { lastRunAt: slot }, ["id"]);
        if (taken) {
            //-- a reminder: its one run is taken, so it turns itself off (and the agent's computers hear of it)
            const job = await this.own(agent, id);
            if (job.once) {
                await this.db.use(AgentJob).updateById(job.id, { enabled: false });
                await this.changed(agent);
            }
            return true;
        }
        //-- not taken: say whether the job is there at all
        await this.own(agent, id);
        return false;
    }

    private async own(agent: Agent, id: string, tx?: ITransaction) {
        const job = await this.db.use(AgentJob, tx).getOne({ _eq: { id, agentId: agent.id } });
        if (!job) throw Errors.NOT_FOUND("Job not found");
        return job;
    }

    private async changed(agent: Agent, tx?: ITransaction) {
        const jobsVersion = nextJobsVersion(agent);
        await this.db.use(Agent, tx).updateById(agent.id, { jobsVersion } as Partial<Agent>);
        return jobsVersion;
    }

    private checkSchedule(cron: string, timezone: string) {
        const problem = cronProblem(cron);
        if (problem) throw Errors.BAD_USER_INPUT(problem);
        if (!isTimeZone(timezone)) throw Errors.BAD_USER_INPUT(`Not a time zone: ${timezone}`);
    }

    //-- one of: a member of the company, another agent of it, or a person outside the platform on a channel
    private async checkGiver(tenantId: string, ownerId: string, giver: AgentJobGiver, tx: ITransaction): Promise<AgentJobGiver> {
        const account = giver.account?.trim();
        const email = giver.email?.trim().toLowerCase();
        const forms = [!!giver.userId, !!giver.agentId, !!(giver.provider || account)].filter(Boolean).length;
        if (forms !== 1) throw Errors.BAD_USER_INPUT("A job's giver is one of: { userId }, { agentId }, or { provider, account, email? }");
        if (giver.userId) {
            const member = giver.userId === ownerId || !!(await this.db.use(TenantMember, tx).getOne({ _eq: { tenantId, userId: giver.userId } }, { projection: ["id"] }));
            if (!member) throw Errors.BAD_USER_INPUT("That giver is not a member of this company");
            return { userId: giver.userId };
        }
        if (giver.agentId) {
            const other = await this.db.use(Agent, tx).getOne({ _eq: { id: giver.agentId, tenantId } }, { projection: ["id", "status"] });
            if (!other || other.status === AgentStatus.DELETED) throw Errors.BAD_USER_INPUT("That giver is not an agent of this company");
            return { agentId: giver.agentId };
        }
        if (!giver.provider || !account) throw Errors.BAD_USER_INPUT("A giver outside the platform has a provider and an account");
        return { provider: giver.provider, account, ...(email && { email }) };
    }
}
