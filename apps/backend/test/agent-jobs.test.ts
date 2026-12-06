import type { AbstractDbAdapter, ITransaction } from "@clairejs/orm";
import { beforeEach, describe, expect, it } from "vitest";

import { Agent, AgentJob, AgentStatus, cronProblem, type Envelope, GiverProvider, Role, Task, TaskStatus, type Tenant, TenantMember } from "common";

import type { ActivityService } from "../src/services/activity-service";
import { AgentJobService, endTaskJobs, MAX_AGENT_JOBS, TASK_JOB_TTL_MS } from "../src/services/agent-job-service";
import { AgentLifecycleService } from "../src/services/agent-lifecycle-service";
import type { PlatformTokenService } from "../src/services/platform-token-service";
import type { AgentPeriodService } from "../src/services/agent-period-service";
import type { AgentQueueService } from "../src/services/agent-queue-service";
import type { AgentService } from "../src/services/agent-service";
import type { ComputerService } from "../src/services/computer-service";
import type { AgentCaller } from "../src/services/agent-loop-service";

type Row = Record<string, unknown> & { id: string };
type Condition = Record<string, unknown>;

//-- just enough of the ORM: _and / _or / _eq (undefined: the field is missing) / _lt
const matches = (row: Row, condition: Condition): boolean =>
    Object.entries(condition).every(([op, value]) => {
        if (op === "_and") return (value as Condition[]).every((part) => matches(row, part));
        if (op === "_or") return (value as Condition[]).some((part) => matches(row, part));
        return Object.entries(value as Record<string, unknown>).every(([field, expected]) => {
            if (op === "_eq") return row[field] === expected;
            if (op === "_lt") return row[field] !== undefined && Number(row[field]) < Number(expected);
            return false;
        });
    });

const fakeDb = (tables: Map<unknown, Row[]>) => {
    let next = 0;
    const repo = (model: unknown) => {
        if (!tables.has(model)) tables.set(model, []);
        const rows = tables.get(model)!;
        return {
            getOne: async (condition: Condition) => rows.find((row) => matches(row, condition)),
            getRecords: async (condition: Condition, options?: { order?: Record<string, "asc" | "desc">[] }) => {
                const hit = rows.filter((row) => matches(row, condition));
                const order = options?.order?.[0];
                if (order) {
                    const [field, direction] = Object.entries(order)[0];
                    hit.sort((a, b) => (Number(a[field]) - Number(b[field])) * (direction === "asc" ? 1 : -1));
                }
                return hit;
            },
            count: async (condition: Condition) => rows.filter((row) => matches(row, condition)).length,
            createOne: async (values: Record<string, unknown>) => {
                const row = { id: `job-${++next}`, createdAt: 1000 + next, ...values };
                rows.push(row);
                return row;
            },
            updateById: async (id: string, update: Record<string, unknown>) => {
                const row = rows.find((other) => other.id === id);
                if (row) Object.assign(row, update);
            },
            updateOne: async (condition: Condition, update: Record<string, unknown>) => {
                const row = rows.find((other) => matches(other, condition));
                if (row) Object.assign(row, update);
                return row && { id: row.id };
            },
            deleteById: async (id: string) => {
                const at = rows.findIndex((row) => row.id === id);
                if (at >= 0) rows.splice(at, 1);
            },
            deleteMany: async (condition: Condition) => {
                for (let at = rows.length - 1; at >= 0; at--) if (matches(rows[at], condition)) rows.splice(at, 1);
            },
        };
    };
    return { use: repo } as unknown as AbstractDbAdapter;
};

const envelope = { v: 1, wraps: [] } as unknown as Envelope;
const tenant = { id: "t1", ownerId: "u-owner" } as Tenant;
const agentRow = (id: string, tenantId = "t1", status = AgentStatus.AVAILABLE) => ({ id, name: id, role: Role.SECRETARY, tenantId, status }) as unknown as Row;
const tx = {} as ITransaction;

let tables: Map<unknown, Row[]>;
let service: AgentJobService;
//-- the caller as the controller reads it: the agent's current row
const as = (id: string): AgentCaller => ({ agent: tables.get(Agent)!.find((row) => row.id === id) as unknown as Agent, tenant });
const jobs = () => tables.get(AgentJob) || [];
const body = (extra: Record<string, unknown> = {}) => ({ cron: "0 9 * * 1-5", timezone: "Asia/Ho_Chi_Minh", giver: { userId: "u-owner" }, content: envelope, ...extra });

beforeEach(() => {
    tables = new Map<unknown, Row[]>([
        [Agent, [agentRow("lisa"), agentRow("steve"), agentRow("gone", "t1", AgentStatus.DELETED), agentRow("xavier", "t2")]],
        [TenantMember, [{ id: "m1", tenantId: "t1", userId: "u-admin" }]],
    ]);
    service = new AgentJobService(fakeDb(tables));
});

describe("the schedule", () => {
    it("takes the five fields in their usual forms, as often as every 15 minutes", () => {
        for (const cron of ["0 9 * * 1-5", "30 8 1,15 * *", "0 */2 * * *", "5 9 * jan-mar mon,wed,fri", "0 0 1-31/2 * 7", "*/15 * * * *", "0,30 * * * *", "5/15 9-17 * * *", "10,25,40,55 * * * *"]) {
            expect(cronProblem(cron)).toBeUndefined();
        }
    });

    it("refuses a bad schedule, and one that would run more often than every 15 minutes", () => {
        expect(cronProblem("0 9 * *")).toMatch(/five fields/);
        expect(cronProblem("60 9 * * *")).toMatch(/minute field/);
        expect(cronProblem("0 9 * * mon-sun-x")).toMatch(/weekday field/);
        expect(cronProblem("0 9 */0 * *")).toMatch(/bad step/);
        expect(cronProblem("5-1 9 * * *")).toMatch(/minute field/);
        expect(cronProblem("*/10 * * * *")).toMatch(/at most once every 15 minutes/);
        expect(cronProblem("0,10 * * * *")).toMatch(/at most once every 15 minutes/);
        //-- round the hour too: 50 and 0 are 10 minutes apart
        expect(cronProblem("0,15,30,50 * * * *")).toMatch(/at most once every 15 minutes/);
        expect(cronProblem("0-5 * * * *")).toMatch(/at most once every 15 minutes/);
    });
});

describe("an agent's jobs", () => {
    it("are kept with their giver, listed oldest first, and change the version", async () => {
        const first = await service.create(as("lisa"), body(), tx);
        const versionAfterFirst = as("lisa").agent.jobsVersion!;
        expect(versionAfterFirst).toBeGreaterThan(0);
        await service.create(as("lisa"), body({ giver: { provider: GiverProvider.SLACK, account: " U9 ", email: "Hanny@KMC.vn" } }), tx);
        const listed = await service.list(as("lisa"));
        expect(listed.jobs.map((job) => job.id)).toEqual([first.id, "job-2"]);
        expect(listed.jobs[1].giver).toEqual({ provider: GiverProvider.SLACK, account: "U9", email: "hanny@kmc.vn" });
        expect(listed.jobs[0]).toMatchObject({ cron: "0 9 * * 1-5", timezone: "Asia/Ho_Chi_Minh", enabled: true, content: envelope });
        expect(listed.version).toBeGreaterThan(versionAfterFirst);
    });

    it("are each agent's own", async () => {
        const job = await service.create(as("lisa"), body(), tx);
        expect((await service.list(as("steve"))).jobs).toEqual([]);
        await expect(service.update(as("steve"), job.id, { enabled: false }, tx)).rejects.toMatchObject({ name: "NOT_FOUND" });
        await expect(service.remove(as("steve"), job.id, tx)).rejects.toMatchObject({ name: "NOT_FOUND" });
        await expect(service.run(as("steve"), job.id, 5000, 10_000)).rejects.toMatchObject({ name: "NOT_FOUND" });
    });

    it("are changed and removed, each change moving the version", async () => {
        const job = await service.create(as("lisa"), body(), tx);
        let version = as("lisa").agent.jobsVersion!;
        const changed = await service.update(as("lisa"), job.id, { cron: "0 10 * * *", enabled: false }, tx);
        expect(changed).toMatchObject({ cron: "0 10 * * *", enabled: false, timezone: "Asia/Ho_Chi_Minh" });
        expect(as("lisa").agent.jobsVersion!).toBeGreaterThan(version);
        version = as("lisa").agent.jobsVersion!;
        await expect(service.update(as("lisa"), job.id, { cron: "*/5 * * * *" }, tx)).rejects.toMatchObject({ name: "BAD_USER_INPUT" });
        await service.remove(as("lisa"), job.id, tx);
        expect(jobs()).toEqual([]);
        expect(as("lisa").agent.jobsVersion!).toBeGreaterThan(version);
    });

    it("check the schedule, the time zone and the limit", async () => {
        await expect(service.create(as("lisa"), body({ cron: "* * * * *" }), tx)).rejects.toMatchObject({ name: "BAD_USER_INPUT" });
        await expect(service.create(as("lisa"), body({ timezone: "Mars/Olympus" }), tx)).rejects.toMatchObject({ name: "BAD_USER_INPUT" });
        for (let at = 0; at < MAX_AGENT_JOBS; at++) await service.create(as("lisa"), body(), tx);
        await expect(service.create(as("lisa"), body(), tx)).rejects.toMatchObject({ name: "BAD_USER_INPUT" });
        expect(jobs()).toHaveLength(MAX_AGENT_JOBS);
    });

    it("have one giver: a member, an agent of the company, or a person on a channel", async () => {
        await service.create(as("lisa"), body({ giver: { userId: "u-admin" } }), tx);
        await service.create(as("lisa"), body({ giver: { agentId: "steve" } }), tx);
        for (const giver of [
            { userId: "u-stranger" },
            { agentId: "xavier" },
            { agentId: "gone" },
            { userId: "u-owner", agentId: "steve" },
            { provider: GiverProvider.LARK },
            {},
        ]) {
            await expect(service.create(as("lisa"), body({ giver }), tx)).rejects.toMatchObject({ name: "BAD_USER_INPUT" });
        }
        expect(jobs().map((job) => job.giver)).toEqual([{ userId: "u-admin" }, { agentId: "steve" }]);
    });
});

describe("a run", () => {
    it("is taken once per slot, never for an older one, and not before it comes", async () => {
        const job = await service.create(as("lisa"), body(), tx);
        expect(await service.run(as("lisa"), job.id, 5000, 10_000)).toBe(true);
        //-- the same slot again (a restart, or the agent's other computer during a move)
        expect(await service.run(as("lisa"), job.id, 5000, 10_000)).toBe(false);
        expect(await service.run(as("lisa"), job.id, 4000, 10_000)).toBe(false);
        expect(await service.run(as("lisa"), job.id, 9000, 10_000)).toBe(true);
        expect(jobs()[0].lastRunAt).toBe(9000);
        await expect(service.run(as("lisa"), job.id, 10_000 + 120_000, 10_000)).rejects.toMatchObject({ name: "BAD_USER_INPUT" });
    });

    it("doesn't change the version, and a paused job doesn't run", async () => {
        const job = await service.create(as("lisa"), body(), tx);
        const version = as("lisa").agent.jobsVersion;
        await service.run(as("lisa"), job.id, 5000, 10_000);
        expect(as("lisa").agent.jobsVersion).toBe(version);
        await service.update(as("lisa"), job.id, { enabled: false }, tx);
        expect(await service.run(as("lisa"), job.id, 9000, 10_000)).toBe(false);
    });

    it("of a reminder turns it off, and the agent's computers hear of it", async () => {
        const job = await service.create(as("lisa"), body({ cron: "19 10 6 12 *", once: true }), tx);
        expect(job.once).toBe(true);
        const version = as("lisa").agent.jobsVersion;
        expect(await service.run(as("lisa"), job.id, 5000, 10_000)).toBe(true);
        expect(jobs()[0].enabled).toBe(false);
        expect(as("lisa").agent.jobsVersion).not.toBe(version);
        expect(await service.run(as("lisa"), job.id, 9000, 10_000)).toBe(false);
    });
});

describe("a check job (a job for a task)", () => {
    beforeEach(() => {
        tables.set(Task, [
            { id: "task-1", tenantId: "t1", ownerAgentId: "lisa", status: TaskStatus.REVIEW },
            { id: "task-2", tenantId: "t1", ownerAgentId: "steve", status: TaskStatus.IN_PROGRESS },
            { id: "task-3", tenantId: "t1", ownerAgentId: "lisa", status: TaskStatus.DONE },
        ]);
    });

    it("serves an open task of the agent's own, and is off 24 hours after it was set", async () => {
        const job = await service.create(as("lisa"), body({ cron: "*/15 * * * *", taskId: "task-1" }), tx, 50_000);
        expect(job).toMatchObject({ taskId: "task-1", expiresAt: 50_000 + TASK_JOB_TTL_MS });
        expect(TASK_JOB_TTL_MS).toBe(24 * 3600 * 1000);
        expect((await service.list(as("lisa"), 60_000)).jobs[0]).toMatchObject({ taskId: "task-1", expiresAt: 50_000 + TASK_JOB_TTL_MS, enabled: true });
        await expect(service.create(as("lisa"), body({ taskId: "task-2" }), tx)).rejects.toMatchObject({ name: "BAD_USER_INPUT" });
        await expect(service.create(as("lisa"), body({ taskId: "task-3" }), tx)).rejects.toMatchObject({ name: "BAD_USER_INPUT" });
        await expect(service.create(as("lisa"), body({ taskId: "nope" }), tx)).rejects.toMatchObject({ name: "BAD_USER_INPUT" });
        //-- a job without a task never expires
        expect((await service.create(as("lisa"), body(), tx)).expiresAt).toBeUndefined();
    });

    it("past its time is turned off when listed, moving the version", async () => {
        await service.create(as("lisa"), body({ taskId: "task-1" }), tx, 0);
        const version = as("lisa").agent.jobsVersion!;
        const listed = await service.list(as("lisa"), TASK_JOB_TTL_MS + 1);
        expect(listed.jobs[0].enabled).toBe(false);
        expect(jobs()[0].enabled).toBe(false);
        expect(listed.version).toBeGreaterThan(version);
    });

    it("past its time is turned off when its run is marked, and doesn't run", async () => {
        const job = await service.create(as("lisa"), body({ taskId: "task-1" }), tx, 0);
        expect(await service.run(as("lisa"), job.id, 1000, 5000)).toBe(true);
        expect(await service.run(as("lisa"), job.id, TASK_JOB_TTL_MS + 1000, TASK_JOB_TTL_MS + 5000)).toBe(false);
        expect(jobs()[0]).toMatchObject({ enabled: false, lastRunAt: 1000 });
    });

    it("goes when its task is done, failed or reopened, and leaves the agent's other jobs", async () => {
        await service.create(as("lisa"), body({ taskId: "task-1" }), tx);
        await service.create(as("lisa"), body({ taskId: "task-1" }), tx);
        await service.create(as("lisa"), body(), tx);
        const version = as("lisa").agent.jobsVersion!;
        await endTaskJobs(fakeDb(tables), "task-1", tx);
        expect(jobs().map((job) => job.taskId)).toEqual([undefined]);
        expect(as("lisa").agent.jobsVersion!).toBeGreaterThan(version);
        //-- nothing for it: nothing moves
        const after = as("lisa").agent.jobsVersion;
        await endTaskJobs(fakeDb(tables), "task-1", tx);
        expect(as("lisa").agent.jobsVersion).toBe(after);
    });
});

describe("a deleted agent", () => {
    it("takes its jobs with it, and leaves the others'", async () => {
        await service.create(as("lisa"), body(), tx);
        await service.create(as("steve"), body(), tx);
        const lifecycle = new AgentLifecycleService(
            fakeDb(tables),
            { hasHistory: async () => false } as unknown as AgentService,
            { release: async () => undefined } as unknown as ComputerService,
            { log: async () => undefined } as unknown as ActivityService,
            { close: async () => undefined } as unknown as AgentPeriodService,
            { remove: async () => undefined } as unknown as AgentQueueService,
            { revokeAgent: async () => undefined } as unknown as PlatformTokenService,
        );
        await lifecycle.delete(as("lisa").agent, { userId: "u-owner", email: "owner@tamidi.com" } as never, tx);
        expect(jobs().map((job) => job.agentId)).toEqual(["steve"]);
    });
});
