import { Register } from "@clairejs/core";
import { AbstractDbAdapter, type ITransaction } from "@clairejs/orm";
import { AbstractService } from "@clairejs/server";

import {
    Agent,
    AgentJob,
    type AgentJobGiver,
    AgentStatus,
    type CreateAgentJobBody,
    cronProblem,
    isTimeZone,
    type RuntimeAgentJob,
    type RuntimeAgentJobsResponse,
    TenantMember,
    type UpdateAgentJobBody,
} from "common";

import type { AgentCaller } from "./agent-loop-service";
import { Errors } from "../utils/errors";

//-- an agent's jobs in all (each run is a model turn on the company's key)
export const MAX_AGENT_JOBS = 50;
//-- a run is for a slot that has come: a little slack for the computer's clock
const SLOT_AHEAD_MS = 60_000;

export const jobInfo = (job: AgentJob): RuntimeAgentJob => ({
    id: job.id,
    cron: job.cron,
    timezone: job.timezone,
    giver: job.giver,
    content: job.content,
    enabled: job.enabled,
    ...(job.once && { once: true }),
    ...(job.lastRunAt && { lastRunAt: job.lastRunAt }),
    createdAt: job.createdAt,
});

//-- Agent jobs (docs/agent-jobs-plan.md): the platform keeps them, durably, and runs nothing; the agent's computer
//-- schedules them. Every call is the agent's own, on its own jobs.
@Register()
export class AgentJobService extends AbstractService {
    constructor(protected readonly db: AbstractDbAdapter) {
        super(db);
    }

    async list({ agent }: AgentCaller): Promise<RuntimeAgentJobsResponse> {
        const jobs = await this.db.use(AgentJob).getRecords({ _eq: { agentId: agent.id } }, { order: [{ createdAt: "asc" }] });
        return { version: agent.jobsVersion || 0, jobs: jobs.map(jobInfo) };
    }

    async create({ agent, tenant }: AgentCaller, body: CreateAgentJobBody, tx: ITransaction): Promise<RuntimeAgentJob> {
        this.checkSchedule(body.cron, body.timezone);
        const count = await this.db.use(AgentJob, tx).count({ _eq: { agentId: agent.id } });
        if (count >= MAX_AGENT_JOBS) throw Errors.BAD_USER_INPUT(`An agent has at most ${MAX_AGENT_JOBS} jobs: cancel one first`);
        const giver = await this.checkGiver(tenant.id, tenant.ownerId, body.giver, tx);
        const job = await this.db
            .use(AgentJob, tx)
            .createOne({ tenantId: tenant.id, agentId: agent.id, cron: body.cron.trim(), timezone: body.timezone, giver, content: body.content, enabled: true, ...(body.once && { once: true }) });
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

    async remove({ agent }: AgentCaller, id: string, tx: ITransaction): Promise<void> {
        const job = await this.own(agent, id, tx);
        await this.db.use(AgentJob, tx).deleteById(job.id);
        await this.changed(agent, tx);
    }

    //-- "Mark run": the slot is taken only if no later or equal slot was run, so two computers (an agent being moved)
    //-- never both run it, and a restart never runs it again.
    async run({ agent }: AgentCaller, id: string, slot: number, now = Date.now()): Promise<boolean> {
        if (slot > now + SLOT_AHEAD_MS) throw Errors.BAD_USER_INPUT("That slot hasn't come yet");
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
        //-- a time, not a counter: it only goes up, and two changes at once can't write the same value back
        await this.db.use(Agent, tx).updateById(agent.id, { jobsVersion: Math.max(Date.now(), (agent.jobsVersion || 0) + 1) } as Partial<Agent>);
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
