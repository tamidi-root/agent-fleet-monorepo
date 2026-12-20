import type { AbstractLogger } from "@clairejs/core";
import type { AbstractDbAdapter, ITransaction } from "@clairejs/orm";
import { beforeEach, describe, expect, it } from "vitest";

import {
    Agent,
    AgentJob,
    AgentStatus,
    Attention,
    AttentionKind,
    AttentionState,
    BUDGET_CAP_REASON,
    chatThread,
    type CreateTaskBody,
    type Envelope,
    GiverProvider,
    InboxDelivery,
    InboxItemKind,
    Project,
    RelayMessage,
    ReviewVerdict,
    Role,
    Task,
    TaskEvent,
    TaskEventType,
    TaskKind,
    NO_PROJECT,
    TASKS_PER_PAGE,
    type TaskPageQuery,
    TaskLevel,
    TaskStatus,
    Tenant,
    TenantMember,
} from "common";

import type { AgentQueueService } from "../src/services/agent-queue-service";
import { type AgentCaller, AgentLoopService } from "../src/services/agent-loop-service";
import type { AgentSpaceService } from "../src/services/agent-space-service";
import type { RealtimeEventService } from "../src/services/realtime/realtime-event-service";
import type { SessionService } from "../src/services/session-service";

type Row = Record<string, unknown> & { id: string };
type Condition = Record<string, unknown>;

//-- just enough of the ORM: _and / _or / _eq / _neq / _in (a list field matches when it holds any) / _gt / _lt / _gte / _lte
const holds = (actual: unknown, wanted: unknown[]) => (Array.isArray(actual) ? actual.some((item) => wanted.includes(item)) : wanted.includes(actual));
const matches = (row: Row, condition: Condition): boolean =>
    Object.entries(condition).every(([op, value]) => {
        if (op === "_and") return (value as Condition[]).every((part) => matches(row, part));
        if (op === "_or") return (value as Condition[]).some((part) => matches(row, part));
        return Object.entries(value as Record<string, unknown>).every(([field, expected]) => {
            if (op === "_eq") return row[field] === expected;
            if (op === "_neq") return row[field] !== expected;
            if (op === "_in") return holds(row[field], expected as unknown[]);
            if (op === "_gt") return Number(row[field]) > Number(expected);
            if (op === "_lt") return Number(row[field]) < Number(expected);
            if (op === "_gte") return Number(row[field]) >= Number(expected);
            if (op === "_lte") return Number(row[field]) <= Number(expected);
            return false;
        });
    });

const fakeDb = (tables: Map<unknown, Row[]>) => {
    let next = 0;
    const repo = (model: unknown) => {
        if (!tables.has(model)) tables.set(model, []);
        const rows = tables.get(model)!;
        const apply = (row: Row, update: Record<string, unknown>) => Object.entries(update).forEach(([key, value]) => (value === null ? delete row[key] : (row[key] = value)));
        const select = (condition: Condition, options?: { order?: Record<string, "asc" | "desc">[]; limit?: number }) => {
            const hit = rows.filter((row) => matches(row, condition));
            const order = options?.order?.[0];
            if (order) {
                const [field, direction] = Object.entries(order)[0];
                hit.sort((a, b) => (Number(a[field]) - Number(b[field])) * (direction === "asc" ? 1 : -1));
            }
            return options?.limit ? hit.slice(0, options.limit) : hit;
        };
        return {
            getById: async (id: string) => rows.find((row) => row.id === id),
            getByIds: async (ids: string[]) => rows.filter((row) => ids.includes(row.id)),
            getOne: async (condition: Condition) => rows.find((row) => matches(row, condition)),
            getRecords: async (condition: Condition, options?: { order?: Record<string, "asc" | "desc">[]; limit?: number }) => select(condition, options),
            getMany: async (condition: Condition, options: { order?: Record<string, "asc" | "desc">[]; limit: number; page: number }) => {
                const hit = select(condition, { order: options.order });
                return { total: hit.length, records: hit.slice((options.page - 1) * options.limit, options.page * options.limit) };
            },
            createOne: async (values: Record<string, unknown>) => {
                const row = { id: `new-${++next}`, createdAt: Date.now(), ...values };
                rows.push(row);
                return row;
            },
            updateById: async (id: string, update: Record<string, unknown>) => {
                const row = rows.find((other) => other.id === id);
                if (row) apply(row, update);
            },
            updateOne: async (condition: Condition, update: Record<string, unknown>) => {
                const row = rows.find((other) => matches(other, condition));
                if (row) apply(row, update);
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
const otherTenant = { id: "t2", ownerId: "u-other" } as Tenant;
const agent = (id: string, role: Role, tenantId = "t1") => ({ id, name: id, role, tenantId, status: AgentStatus.AVAILABLE, computerId: "c" }) as unknown as Agent;
const lisa = agent("lisa", Role.SECRETARY);
const steve = agent("steve", Role.PROJECT_MANAGER);
const minh = agent("minh", Role.ENGINEER);
const lan = agent("lan", Role.ENGINEER);
const xavier = agent("xavier", Role.PROJECT_MANAGER, "t2");
const as = (who: Agent, of: Tenant = tenant): AgentCaller => ({ agent: who, tenant: of });

let tables: Map<unknown, Row[]>;
let sent: { agentId: string; kind: string; id: string }[];
let service: AgentLoopService;
let refs = 0;
const ref = () => `ref-${String(++refs).padStart(16, "0")}`;
const committed = async (run: (tx: ITransaction) => Promise<unknown>) => {
    const tx = { commit: async () => undefined } as unknown as ITransaction;
    const result = await run(tx);
    await tx.commit();
    return result;
};
const rows = (model: unknown) => tables.get(model) || [];
const taskRow = (id: string) => rows(Task).find((row) => row.id === id)!;

beforeEach(() => {
    tables = new Map<unknown, Row[]>([
        [Agent, [lisa, steve, minh, lan, xavier].map((one) => ({ ...one }) as unknown as Row)],
        [Project, [{ id: "a", tenantId: "t1", name: "Shopfront", pmId: "steve", engineerIds: ["minh"] }]],
        [TenantMember, [{ id: "m1", tenantId: "t1", userId: "u-admin" }]],
    ]);
    sent = [];
    const queues = {
        send: async (agentId: string, pointer: { kind: string; id: string }) => {
            sent.push({ agentId, ...pointer });
        },
        delete: async () => undefined,
    } as unknown as AgentQueueService;
    const realtime = { publish: async () => undefined } as unknown as RealtimeEventService;
    const logger = { error: () => undefined, warn: () => undefined, info: () => undefined } as unknown as AbstractLogger;
    service = new AgentLoopService(fakeDb(tables), queues, {} as SessionService, {} as AgentSpaceService, realtime, logger);
});

describe("relay/since: an internal thread's follow-ups", () => {
    beforeEach(() => {
        tables.set(RelayMessage, [
            { id: "m1", tenantId: "t1", threadKey: "th1", fromAgentId: "steve", toAgentIds: ["minh"], dedupeKey: "d1", envelope, createdAt: 1000 },
            { id: "m3", tenantId: "t1", threadKey: "th1", fromAgentId: "steve", toAgentIds: ["minh"], dedupeKey: "d3", envelope, createdAt: 3000 },
            { id: "m2", tenantId: "t1", threadKey: "th1", fromAgentId: "steve", toAgentIds: ["minh"], dedupeKey: "d2", envelope, createdAt: 2500 },
            { id: "m4", tenantId: "t1", threadKey: "th1", fromAgentId: "minh", toAgentIds: ["steve"], dedupeKey: "d4", envelope, createdAt: 4000 },
            { id: "m5", tenantId: "t1", threadKey: "th2", fromAgentId: "steve", toAgentIds: ["lan"], dedupeKey: "d5", envelope, createdAt: 5000 },
            { id: "m6", tenantId: "t2", threadKey: "th1", fromAgentId: "xavier", toAgentIds: ["minh"], dedupeKey: "d6", envelope, createdAt: 6000 },
        ]);
    });

    it("returns the caller's rows after the time, oldest first, in the chat/replies shape", async () => {
        const messages = await service.relaySince(as(minh), "th1", 2000);
        expect(messages.map((message) => message.id)).toEqual(["m2", "m3"]);
        expect(messages[0]).toEqual({ id: "m2", threadKey: "th1", fromAgentId: "steve", toAgentIds: ["minh"], dedupeKey: "d2", envelope, createdAt: 2500 });
        expect((await service.relaySince(as(minh), "th1", 0)).map((message) => message.id)).toEqual(["m1", "m2", "m3"]);
    });

    it("another agent's thread reads as empty", async () => {
        expect(await service.relaySince(as(minh), "th2", 0)).toEqual([]);
    });

    it("another tenant's rows are never returned", async () => {
        expect((await service.relaySince(as(minh), "th1", 3500)).map((message) => message.id)).toEqual([]);
        expect(await service.relaySince(as(xavier, otherTenant), "th1", 0)).toEqual([]);
    });

    it("the console thread is not read here", async () => {
        await expect(service.relaySince(as(minh), chatThread("minh"), 0)).rejects.toMatchObject({ name: "BAD_USER_INPUT" });
    });
});

describe("files on the internal channel: keys recorded with the message, read by the agents it is between", () => {
    const fileKey = "chat/AAAAAAAAAAAAAAAAAAAAAAAA";
    let links: { agentId: string; key: string; access: string }[];

    beforeEach(() => {
        links = [];
        const space = {
            link: async (_tenant: Tenant, owner: Agent, key: string, access: string) => {
                links.push({ agentId: owner.id, key, access });
                return { url: `https://s3/${owner.id}/${key}`, expiresAt: 1 };
            },
        } as unknown as AgentSpaceService;
        const queues = { send: async () => undefined } as unknown as AgentQueueService;
        const realtime = { publish: async () => undefined } as unknown as RealtimeEventService;
        const logger = { error: () => undefined, warn: () => undefined, info: () => undefined } as unknown as AbstractLogger;
        service = new AgentLoopService(fakeDb(tables), queues, {} as SessionService, space, realtime, logger);
    });

    const send = (fileKeys: string[], dedupeKey = "f1") =>
        committed((tx) => service.send(as(steve), { threadKey: "talk:1", toAgentIds: ["minh"], projectId: "a", dedupeKey, envelope, fileKeys }, tx));

    it("a message with only files is sent, and its keys are kept with it", async () => {
        const { id } = (await send([fileKey, fileKey])) as { id: string };
        expect(rows(RelayMessage).find((row) => row.id === id)).toMatchObject({ fromAgentId: "steve", toAgentIds: ["minh"], fileKeys: [fileKey] });
    });

    it("only the sender's chat files, at most ten", async () => {
        await expect(send(["memory/ops/x"])).rejects.toMatchObject({ name: "BAD_USER_INPUT" });
        const many = Array.from({ length: 11 }, (_, at) => `chat/AAAAAAAAAAAAAAAAAAAAAA${String(at).padStart(2, "0")}`);
        await expect(send(many, "f2")).rejects.toMatchObject({ name: "BAD_USER_INPUT" });
    });

    it("a recipient (and the sender) gets a read link into the sender's folder", async () => {
        const { id } = (await send([fileKey])) as { id: string };
        expect(await service.relayFileUrl(as(minh), id, fileKey)).toEqual({ url: `https://s3/steve/${fileKey}`, expiresAt: 1 });
        await service.relayFileUrl(as(steve), id, fileKey);
        expect(links).toEqual([
            { agentId: "steve", key: fileKey, access: "read" },
            { agentId: "steve", key: fileKey, access: "read" },
        ]);
    });

    it("anyone else, another key, or another tenant is refused", async () => {
        const { id } = (await send([fileKey])) as { id: string };
        await expect(service.relayFileUrl(as(lan), id, fileKey)).rejects.toMatchObject({ name: "ACCESS_DENIED" });
        await expect(service.relayFileUrl(as(minh), id, "chat/BBBBBBBBBBBBBBBBBBBBBBBB")).rejects.toMatchObject({ name: "BAD_USER_INPUT" });
        await expect(service.relayFileUrl(as(xavier, otherTenant), id, fileKey)).rejects.toMatchObject({ name: "NOT_FOUND" });
        expect(links).toEqual([]);
    });
});

const work = (extra: Partial<CreateTaskBody>): CreateTaskBody => ({ ref: ref(), kind: TaskKind.WORK, content: envelope, ...extra });
const slackThread = { channel: "C1", threadTs: "1.2" };

describe("work recorded from a thread: the giver is whoever asked", () => {
    it("the tenant owner proven on the channel: createdByUserId", async () => {
        const task = await committed((tx) => service.createTask(as(lisa), work({ slackThread, giver: { userId: "u-owner" } }), tx));
        expect(taskRow((task as Task).id)).toMatchObject({ createdByUserId: "u-owner", slackThread, level: TaskLevel.REQUEST });
        expect(taskRow((task as Task).id).giver).toBeUndefined();
    });

    it("another member of the company; a user who isn't one is refused", async () => {
        const task = await committed((tx) => service.createTask(as(lisa), work({ slackThread, giver: { userId: "u-admin" } }), tx));
        expect(taskRow((task as Task).id).createdByUserId).toBe("u-admin");
        await expect(committed((tx) => service.createTask(as(lisa), work({ slackThread, giver: { userId: "u-stranger" } }), tx))).rejects.toMatchObject({ name: "BAD_USER_INPUT" });
    });

    it("a person outside the platform: no createdByUserId, the giver kept", async () => {
        const giver = { provider: GiverProvider.SLACK, account: "U123", email: "ann@example.com" };
        const task = await committed((tx) => service.createTask(as(steve), work({ slackThread, giver }), tx));
        const row = taskRow((task as Task).id);
        expect(row.createdByUserId).toBeUndefined();
        expect(row.createdByAgentId).toBeUndefined();
        expect(row.giver).toEqual(giver);
        expect(task).toMatchObject({ giver, level: TaskLevel.ORDER });
    });

    it("no giver named (an older runtime): the tenant owner, as before", async () => {
        const task = await committed((tx) => service.createTask(as(lisa), work({ larkThread: { chatId: "oc_1", rootId: "om_1" } }), tx));
        expect(taskRow((task as Task).id).createdByUserId).toBe("u-owner");
    });

    it("a person on Telegram: the thread (with its topic) and the giver kept", async () => {
        const telegramThread = { chatId: "-1001234", rootId: "77", topicId: "5", connector: "app-ref" };
        const giver = { provider: GiverProvider.TELEGRAM, account: "123456789" };
        const task = await committed((tx) => service.createTask(as(steve), work({ telegramThread, giver }), tx));
        expect(taskRow((task as Task).id)).toMatchObject({ telegramThread, giver });
        expect(task).toMatchObject({ telegramThread, giver });
        await expect(committed((tx) => service.createTask(as(steve), work({ telegramThread, giver: { provider: GiverProvider.SLACK, account: "U1" } }), tx))).rejects.toMatchObject({
            name: "BAD_USER_INPUT",
        });
        await expect(committed((tx) => service.createTask(as(steve), work({ telegramThread, slackThread }), tx))).rejects.toMatchObject({ name: "BAD_USER_INPUT" });
    });

    it("a person on Google Chat: the space, thread and giver kept", async () => {
        const googleChatThread = { space: "spaces/AAA", thread: "spaces/AAA/threads/T1", rootId: "spaces/AAA/messages/M1", connector: "app-ref" };
        const giver = { provider: GiverProvider.GOOGLE_CHAT, account: "users/123", email: "ann@example.com" };
        const task = await committed((tx) => service.createTask(as(steve), work({ googleChatThread, giver }), tx));
        expect(taskRow((task as Task).id)).toMatchObject({ googleChatThread, giver });
        expect(task).toMatchObject({ googleChatThread, giver });
        await expect(committed((tx) => service.createTask(as(steve), work({ googleChatThread, giver: { provider: GiverProvider.TELEGRAM, account: "1" } }), tx))).rejects.toMatchObject({
            name: "BAD_USER_INPUT",
        });
        await expect(committed((tx) => service.createTask(as(steve), work({ googleChatThread, slackThread }), tx))).rejects.toMatchObject({ name: "BAD_USER_INPUT" });
    });

    it("one thread only, and an outside giver's provider is the thread's", async () => {
        await expect(committed((tx) => service.createTask(as(lisa), work({ slackThread, larkThread: { chatId: "oc_1", rootId: "om_1" } }), tx))).rejects.toMatchObject({ name: "BAD_USER_INPUT" });
        await expect(committed((tx) => service.createTask(as(lisa), work({ slackThread, giver: { provider: GiverProvider.LARK, account: "ou_1" } }), tx))).rejects.toMatchObject({
            name: "BAD_USER_INPUT",
        });
        await expect(committed((tx) => service.createTask(as(lisa), work({ slackThread, giver: { userId: "u-owner", provider: GiverProvider.SLACK, account: "U1" } }), tx))).rejects.toMatchObject({
            name: "BAD_USER_INPUT",
        });
    });
});

describe("work an agent asked for over the internal relay", () => {
    beforeEach(() => {
        tables.set(RelayMessage, [
            { id: "ask", tenantId: "t1", threadKey: "internal:1", fromAgentId: "steve", toAgentIds: ["minh"], projectId: "a", dedupeKey: "k1", envelope, createdAt: 1 },
            { id: "skip", tenantId: "t1", threadKey: "internal:2", fromAgentId: "lisa", toAgentIds: ["minh"], dedupeKey: "k2", envelope, createdAt: 2 },
            { id: "theirs", tenantId: "t1", threadKey: "internal:3", fromAgentId: "steve", toAgentIds: ["lan"], dedupeKey: "k3", envelope, createdAt: 3 },
            { id: "owner", tenantId: "t1", threadKey: chatThread("lisa"), fromUserId: "u-owner", toAgentIds: ["lisa"], dedupeKey: "k4", envelope, createdAt: 4 },
        ]);
    });

    it("the asking agent is the giver, and its inbox gets the REVIEW on hand-in", async () => {
        const task = (await committed((tx) => service.createTask(as(minh), work({ fromMessageId: "ask", projectId: "a" }), tx))) as Task;
        expect(taskRow(task.id)).toMatchObject({ createdByAgentId: "steve", ownerAgentId: "minh", fromMessageId: "ask", level: TaskLevel.WORK_ITEM });
        expect(taskRow(task.id).createdByUserId).toBeUndefined();
        //-- the same message again is the same task
        const again = (await committed((tx) => service.createTask(as(minh), work({ fromMessageId: "ask", projectId: "a" }), tx))) as Task;
        expect(again.id).toBe(task.id);

        Object.assign(taskRow(task.id), { status: TaskStatus.IN_PROGRESS, leaseToken: "lease", leaseUntil: Date.now() + 60_000 });
        await committed((tx) => service.updateTask(as(minh), task.id, { leaseToken: "lease", status: TaskStatus.REVIEW, handIn: { ref: ref(), envelope } }, tx));
        expect(taskRow(task.id).status).toBe(TaskStatus.REVIEW);
        expect(rows(InboxDelivery)).toContainEqual(expect.objectContaining({ agentId: "steve", kind: InboxItemKind.REVIEW, itemId: task.id }));
        expect(sent).toContainEqual(expect.objectContaining({ agentId: "steve", kind: InboxItemKind.REVIEW, id: task.id }));
    });

    it("outside the chain, the existing refusal", async () => {
        await expect(committed((tx) => service.createTask(as(minh), work({ fromMessageId: "skip" }), tx))).rejects.toMatchObject({ name: "TASK_NOT_ALLOWED" });
    });

    it("a message not addressed to the caller is not found", async () => {
        await expect(committed((tx) => service.createTask(as(minh), work({ fromMessageId: "theirs" }), tx))).rejects.toMatchObject({ name: "NOT_FOUND" });
        await expect(committed((tx) => service.createTask(as(minh), work({ fromMessageId: "owner" }), tx))).rejects.toMatchObject({ name: "NOT_FOUND" });
    });

    it("the tenant owner's console message still makes the owner the giver", async () => {
        const task = (await committed((tx) => service.createTask(as(lisa), work({ fromMessageId: "owner" }), tx))) as Task;
        expect(taskRow(task.id)).toMatchObject({ createdByUserId: "u-owner", level: TaskLevel.REQUEST });
        expect(taskRow(task.id).createdByAgentId).toBeUndefined();
    });
});

describe("work a job's run takes on: the job's giver gives it", () => {
    beforeEach(() => {
        tables.set(AgentJob, [
            { id: "owners", tenantId: "t1", agentId: "lisa", cron: "0 9 * * *", timezone: "UTC", giver: { userId: "u-owner" }, content: envelope, enabled: true },
            { id: "steves", tenantId: "t1", agentId: "minh", cron: "0 9 * * *", timezone: "UTC", giver: { agentId: "steve" }, content: envelope, enabled: true },
            { id: "hannys", tenantId: "t1", agentId: "lisa", cron: "0 9 * * *", timezone: "UTC", giver: { provider: GiverProvider.SLACK, account: "U9" }, content: envelope, enabled: true },
            { id: "lans", tenantId: "t1", agentId: "lan", cron: "0 9 * * *", timezone: "UTC", giver: { userId: "u-owner" }, content: envelope, enabled: true },
        ]);
    });

    it("a member who set it gives it, and reviews it in the console; one task per run", async () => {
        const body = work({ fromJobId: "owners" });
        const task = (await committed((tx) => service.createTask(as(lisa), body, tx))) as Task;
        expect(taskRow(task.id)).toMatchObject({ createdByUserId: "u-owner", ownerAgentId: "lisa", level: TaskLevel.REQUEST });
        const again = (await committed((tx) => service.createTask(as(lisa), body, tx))) as Task;
        expect(again.id).toBe(task.id);
        expect(sent.filter((pointer) => pointer.kind === InboxItemKind.TASK)).toHaveLength(1);
    });

    it("an agent that set it gives it within the chain, and gets the REVIEW", async () => {
        const task = (await committed((tx) => service.createTask(as(minh), work({ fromJobId: "steves", projectId: "a" }), tx))) as Task;
        expect(taskRow(task.id)).toMatchObject({ createdByAgentId: "steve", ownerAgentId: "minh", level: TaskLevel.WORK_ITEM });
    });

    it("a person outside the platform's job goes through their thread; another agent's job isn't found", async () => {
        await expect(committed((tx) => service.createTask(as(lisa), work({ fromJobId: "hannys" }), tx))).rejects.toMatchObject({ name: "BAD_USER_INPUT" });
        await expect(committed((tx) => service.createTask(as(lisa), work({ fromJobId: "lans" }), tx))).rejects.toMatchObject({ name: "NOT_FOUND" });
        await expect(committed((tx) => service.createTask(as(lan), work({ fromJobId: "lans" }), tx))).rejects.toMatchObject({ name: "TASK_NOT_ALLOWED" });
    });
});

describe("a giver outside the platform reviews in the thread; the doer records it", () => {
    const handedIn = async (giver: CreateTaskBody["giver"]) => {
        const task = (await committed((tx) => service.createTask(as(lisa), work({ slackThread, giver }), tx))) as Task;
        Object.assign(taskRow(task.id), { status: TaskStatus.IN_PROGRESS, leaseToken: "lease", leaseUntil: Date.now() + 60_000 });
        await committed((tx) => service.updateTask(as(lisa), task.id, { leaseToken: "lease", status: TaskStatus.REVIEW, handIn: { ref: ref(), envelope } }, tx));
        return task.id;
    };
    const outside = { provider: GiverProvider.SLACK, account: "U123" };

    it("hand-in doesn't fail and sends no REVIEW to anyone", async () => {
        const id = await handedIn(outside);
        expect(taskRow(id).status).toBe(TaskStatus.REVIEW);
        expect(rows(InboxDelivery).filter((row) => row.kind === InboxItemKind.REVIEW)).toEqual([]);
    });

    it("accept: DONE", async () => {
        const id = await handedIn(outside);
        await committed((tx) => service.updateTask(as(lisa), id, { review: { ref: ref(), verdict: ReviewVerdict.ACCEPT, envelope } }, tx));
        expect(taskRow(id).status).toBe(TaskStatus.DONE);
        expect(rows(TaskEvent)).toContainEqual(expect.objectContaining({ taskId: id, type: TaskEventType.REVIEWED, verdict: ReviewVerdict.ACCEPT, byAgentId: "lisa" }));
    });

    it("reopen: READY with the feedback, again and again (a person has no reopen limit)", async () => {
        const id = await handedIn(outside);
        for (let round = 1; round <= 5; round++) {
            Object.assign(taskRow(id), { status: TaskStatus.REVIEW });
            await committed((tx) => service.updateTask(as(lisa), id, { review: { ref: ref(), verdict: ReviewVerdict.REOPEN, envelope } }, tx));
            expect(taskRow(id)).toMatchObject({ status: TaskStatus.READY, reopens: round });
        }
        expect(rows(TaskEvent).filter((row) => row.taskId === id && row.verdict === ReviewVerdict.REOPEN)).toHaveLength(5);
    });

    it("only the doer records it", async () => {
        const id = await handedIn(outside);
        await expect(committed((tx) => service.updateTask(as(steve), id, { review: { ref: ref(), verdict: ReviewVerdict.ACCEPT, envelope } }, tx))).rejects.toMatchObject({ name: "ACCESS_DENIED" });
    });

    it("a doer can't review on behalf of a platform giver", async () => {
        const id = await handedIn({ userId: "u-owner" });
        await expect(committed((tx) => service.updateTask(as(lisa), id, { review: { ref: ref(), verdict: ReviewVerdict.ACCEPT, envelope } }, tx))).rejects.toMatchObject({ name: "ACCESS_DENIED" });
        expect(taskRow(id).status).toBe(TaskStatus.REVIEW);
    });
});

describe("the person who gave a task says it is done in a conversation; the doer records their word", () => {
    //-- the tenant owner told Nathan "good, mark it done": only the console's Accept closed it
    const handedIn = async () => {
        const task = (await committed((tx) => service.createTask(as(lisa), work({ slackThread, giver: { userId: "u-owner" } }), tx))) as Task;
        Object.assign(taskRow(task.id), { status: TaskStatus.IN_PROGRESS, leaseToken: "lease", leaseUntil: Date.now() + 60_000, createdAt: Date.now() - 60_000 });
        await committed((tx) => service.updateTask(as(lisa), task.id, { leaseToken: "lease", status: TaskStatus.REVIEW, handIn: { ref: ref(), envelope } }, tx));
        return task.id;
    };
    const said = (id: string, extra: Partial<Row> = {}) =>
        (tables.get(RelayMessage) ?? tables.set(RelayMessage, []).get(RelayMessage)!).push({ id, tenantId: "t1", fromUserId: "u-owner", threadKey: chatThread("lisa"), toAgentIds: ["lisa"], createdAt: Date.now(), ...extra } as Row);
    const accept = (id: string, giversWord: { messageId?: string; provider?: string }, verdict = ReviewVerdict.ACCEPT) =>
        committed((tx) => service.updateTask(as(lisa), id, { review: { ref: ref(), verdict, envelope }, giversWord }, tx));

    it("their console message to the doer: accepted, the event names both", async () => {
        const id = await handedIn();
        said("msg-ok");
        await accept(id, { messageId: "msg-ok" });
        expect(taskRow(id).status).toBe(TaskStatus.DONE);
        expect(rows(TaskEvent)).toContainEqual(expect.objectContaining({ taskId: id, type: TaskEventType.REVIEWED, verdict: ReviewVerdict.ACCEPT, byAgentId: "lisa", byUserId: "u-owner" }));
    });

    it("someone else's message, another agent's chat, or one from before the task is refused", async () => {
        const id = await handedIn();
        said("msg-admin", { fromUserId: "u-admin" });
        said("msg-steve", { threadKey: chatThread("steve") });
        said("msg-old", { createdAt: Date.now() - 3_600_000 });
        for (const messageId of ["msg-admin", "msg-steve", "msg-old", "msg-none"]) {
            await expect(accept(id, { messageId })).rejects.toMatchObject({ name: "ACCESS_DENIED" });
        }
        expect(taskRow(id).status).toBe(TaskStatus.REVIEW);
    });

    it("on a chat app the runtime proved them: recorded; an unknown place isn't", async () => {
        const id = await handedIn();
        await expect(accept(id, { provider: "email" })).rejects.toMatchObject({ name: "BAD_USER_INPUT" });
        await accept(id, { provider: "telegram" });
        expect(taskRow(id).status).toBe(TaskStatus.DONE);
    });

    it("reopened on their word, as often as they say (a person has no reopen limit)", async () => {
        const id = await handedIn();
        for (let round = 1; round <= 5; round++) {
            Object.assign(taskRow(id), { status: TaskStatus.REVIEW });
            await accept(id, { provider: "slack" }, ReviewVerdict.REOPEN);
            expect(taskRow(id)).toMatchObject({ status: TaskStatus.READY, reopens: round });
        }
    });

    it("a blocked task they say is done: marked done, as with the console's Mark as", async () => {
        const id = await handedIn();
        Object.assign(taskRow(id), { status: TaskStatus.BLOCKED });
        await committed((tx) => service.updateTask(as(lisa), id, { status: TaskStatus.DONE, giversWord: { provider: "slack" } }, tx));
        expect(taskRow(id).status).toBe(TaskStatus.DONE);
        expect(rows(TaskEvent)).toContainEqual(expect.objectContaining({ taskId: id, type: TaskEventType.MARKED_DONE, byAgentId: "lisa", byUserId: "u-owner" }));
        //-- one still being worked on isn't: it is handed in first
        Object.assign(taskRow(id), { status: TaskStatus.IN_PROGRESS });
        await expect(committed((tx) => service.updateTask(as(lisa), id, { status: TaskStatus.DONE, giversWord: { provider: "slack" } }, tx))).rejects.toMatchObject({ name: "BAD_USER_INPUT" });
    });

    it("only the doer of a task a person gave", async () => {
        const id = await handedIn();
        said("msg-ok");
        await expect(committed((tx) => service.updateTask(as(steve), id, { review: { ref: ref(), verdict: ReviewVerdict.ACCEPT, envelope }, giversWord: { messageId: "msg-ok" } }, tx))).rejects.toMatchObject({ name: "ACCESS_DENIED" });
    });
});

describe("the secretary represents the tenant owner: its message carries their word to the doer", () => {
    //-- the tenant owner asked the secretary to have Mina close her tasks: neither had a way to
    const handedIn = async (giver = "u-owner") => {
        const task = (await committed((tx) => service.createTask(as(steve), work({ slackThread, giver: { userId: giver } }), tx))) as Task;
        Object.assign(taskRow(task.id), { status: TaskStatus.IN_PROGRESS, leaseToken: "lease", leaseUntil: Date.now() + 60_000, createdAt: Date.now() - 60_000 });
        await committed((tx) => service.updateTask(as(steve), task.id, { leaseToken: "lease", status: TaskStatus.REVIEW, handIn: { ref: ref(), envelope } }, tx));
        return task.id;
    };
    const said = (id: string, extra: Partial<Row> = {}) =>
        (tables.get(RelayMessage) ?? tables.set(RelayMessage, []).get(RelayMessage)!).push({ id, tenantId: "t1", fromAgentId: "lisa", threadKey: "lisa-steve", toAgentIds: ["steve"], createdAt: Date.now(), ...extra } as Row);
    const settle = (who: Agent, id: string, messageId: string) =>
        committed((tx) => service.updateTask(as(who), id, { review: { ref: ref(), verdict: ReviewVerdict.ACCEPT, envelope }, giversWord: { messageId } }, tx));

    it("the secretary's message to the PM: the PM records the tenant owner's word on its own task", async () => {
        const id = await handedIn();
        said("msg-lisa");
        await settle(steve, id, "msg-lisa");
        expect(taskRow(id).status).toBe(TaskStatus.DONE);
        expect(rows(TaskEvent)).toContainEqual(expect.objectContaining({ taskId: id, type: TaskEventType.REVIEWED, verdict: ReviewVerdict.ACCEPT, byAgentId: "steve", byUserId: "u-owner" }));
    });

    it("a blocked one is marked done on it", async () => {
        const id = await handedIn();
        Object.assign(taskRow(id), { status: TaskStatus.BLOCKED });
        said("msg-lisa");
        await committed((tx) => service.updateTask(as(steve), id, { status: TaskStatus.DONE, giversWord: { messageId: "msg-lisa" } }, tx));
        expect(taskRow(id).status).toBe(TaskStatus.DONE);
    });

    it("another agent's message, one to someone else, one from before the task, or another tenant's is refused", async () => {
        const id = await handedIn();
        said("msg-minh", { fromAgentId: "minh" });
        said("msg-to-minh", { toAgentIds: ["minh"] });
        said("msg-old", { createdAt: Date.now() - 3_600_000 });
        said("msg-t2", { tenantId: "t2" });
        for (const messageId of ["msg-minh", "msg-to-minh", "msg-old", "msg-t2"]) {
            await expect(settle(steve, id, messageId)).rejects.toMatchObject({ name: "ACCESS_DENIED" });
        }
        expect(taskRow(id).status).toBe(TaskStatus.REVIEW);
    });

    it("only for work the tenant owner gave, and only the doer records it", async () => {
        const id = await handedIn("u-admin");
        said("msg-lisa");
        await expect(settle(steve, id, "msg-lisa")).rejects.toMatchObject({ name: "ACCESS_DENIED" });
        const owners = await handedIn();
        said("msg-lisa-minh", { toAgentIds: ["minh"] });
        await expect(settle(minh, owners, "msg-lisa-minh")).rejects.toMatchObject({ name: "ACCESS_DENIED" });
    });
});

describe("questions go to anyone on the team who can answer", () => {
    const question = (ownerAgentId: string, extra: Partial<CreateTaskBody> = {}): CreateTaskBody => ({ ref: ref(), kind: TaskKind.QUESTION, ownerAgentId, content: envelope, ...extra });

    it("a PM asks an engineer on a project it manages", async () => {
        const task = (await committed((tx) => service.createTask(as(steve), question("minh", { projectId: "a" }), tx))) as Task;
        expect(taskRow(task.id)).toMatchObject({ kind: TaskKind.QUESTION, ownerAgentId: "minh", createdByAgentId: "steve" });
        expect(sent).toContainEqual(expect.objectContaining({ agentId: "minh", id: task.id }));
    });

    it("the secretary asks a PM", async () => {
        const task = (await committed((tx) => service.createTask(as(lisa), question("steve"), tx))) as Task;
        expect(taskRow(task.id)).toMatchObject({ kind: TaskKind.QUESTION, ownerAgentId: "steve", createdByAgentId: "lisa" });
    });

    it("upward questions still go through", async () => {
        await expect(committed((tx) => service.createTask(as(minh), question("steve", { projectId: "a" }), tx))).resolves.toBeDefined();
        await expect(committed((tx) => service.createTask(as(steve), question("lisa"), tx))).resolves.toBeDefined();
    });

    it("a question with an engineer names its project", async () => {
        await expect(committed((tx) => service.createTask(as(minh), question("lisa"), tx))).rejects.toMatchObject({ name: "BAD_USER_INPUT" });
        await expect(committed((tx) => service.createTask(as(lisa), question("minh"), tx))).rejects.toMatchObject({ name: "BAD_USER_INPUT" });
    });

    it("on a project's work, someone on that project or the secretary; never itself", async () => {
        await expect(committed((tx) => service.createTask(as(steve), question("lan", { projectId: "a" }), tx))).rejects.toMatchObject({ name: "TASK_NOT_ALLOWED" });
        await expect(committed((tx) => service.createTask(as(minh), question("lisa", { projectId: "a" }), tx))).resolves.toBeDefined();
        await expect(committed((tx) => service.createTask(as(lisa), question("minh", { projectId: "a" }), tx))).resolves.toBeDefined();
        await expect(committed((tx) => service.createTask(as(minh), question("minh", { projectId: "a" }), tx))).rejects.toMatchObject({ name: "TASK_NOT_ALLOWED" });
    });
});

describe("a help request", () => {
    it("leaves Need attention when the owner replies in the agent's chat", async () => {
        await committed((tx) => service.raiseHelp(as(lisa), tx));
        await committed((tx) => service.raiseHelp(as(steve), tx));
        await committed((tx) => service.sendFromOwner("t1", "u-admin", "lisa", { dedupeKey: "r1", envelope }, tx));
        const states = Object.fromEntries(rows(Attention).map((row) => [row.agentId, row.state]));
        expect(states).toEqual({ lisa: AttentionState.ANSWERED, steve: AttentionState.OPEN });
        expect(rows(Attention).every((row) => row.kind === AttentionKind.HELP)).toBe(true);
    });
});

describe("the spending cap: a task blocked until the tenant owner continues it", () => {
    beforeEach(() => {
        tables.set(Task, [
            { id: "cap", tenantId: "t1", ref: "task-ref", kind: TaskKind.WORK, level: TaskLevel.WORK_ITEM, projectId: "a", ownerAgentId: "minh", createdByAgentId: "steve",
              status: TaskStatus.IN_PROGRESS, leaseToken: "lease", leaseUntil: Date.now() + 60_000, content: envelope, attempts: 1, createdAt: 1 },
        ]);
    });

    const block = (reason?: string) =>
        committed((tx) => service.updateTask(as(minh), "cap", { leaseToken: "lease", status: TaskStatus.BLOCKED, ...(reason && { reason }) }, tx));

    it("the receiver blocks it at the cap: the lease is released, nothing is queued, the giver isn't woken", async () => {
        await block(BUDGET_CAP_REASON);
        expect(taskRow("cap")).toMatchObject({ status: TaskStatus.BLOCKED, reason: BUDGET_CAP_REASON });
        expect(taskRow("cap").leaseToken).toBeUndefined();
        expect(taskRow("cap").doneAt).toBeUndefined();
        expect(sent).toEqual([]);
    });

    it("blocked for any other reason is refused", async () => {
        await expect(block()).rejects.toMatchObject({ name: "BAD_USER_INPUT" });
        await expect(block("tired")).rejects.toMatchObject({ name: "BAD_USER_INPUT" });
        expect(taskRow("cap").status).toBe(TaskStatus.IN_PROGRESS);
    });

    it("continued: READY again, its reason cleared, back on the receiver's queue", async () => {
        await block(BUDGET_CAP_REASON);
        await committed((tx) => service.continueTask(taskRow("cap") as unknown as Task, "u-owner", tx));
        expect(taskRow("cap").status).toBe(TaskStatus.READY);
        expect(taskRow("cap").reason).toBeUndefined();
        expect(sent).toContainEqual(expect.objectContaining({ agentId: "minh", id: "cap" }));
    });

    it("only a task stopped at the cap is continued", async () => {
        await expect(committed((tx) => service.continueTask(taskRow("cap") as unknown as Task, "u-owner", tx))).rejects.toMatchObject({ name: "BAD_USER_INPUT" });
    });
});

describe("failed work: why it failed is kept, and the tenant owner tries it again", () => {
    beforeEach(() => {
        tables.set(Task, [
            { id: "f", tenantId: "t1", ref: "task-ref", kind: TaskKind.WORK, level: TaskLevel.ORDER, projectId: "a", ownerAgentId: "steve", createdByUserId: "u-owner",
              status: TaskStatus.IN_PROGRESS, leaseToken: "lease", leaseUntil: Date.now() + 60_000, content: envelope, attempts: 1, createdAt: 1 },
        ]);
    });

    const fail = () =>
        committed((tx) => service.updateTask(as(steve), "f", { leaseToken: "lease", status: TaskStatus.FAILED, reason: "keeps-crashing", failure: { ref: "failure-ref-0123456", envelope } }, tx));

    it("the receiver fails it with its last error, sealed, as a FAILED event", async () => {
        await fail();
        expect(taskRow("f")).toMatchObject({ status: TaskStatus.FAILED, reason: "keeps-crashing" });
        expect(rows(TaskEvent)).toContainEqual(expect.objectContaining({ taskId: "f", type: TaskEventType.FAILED, ref: "failure-ref-0123456", byAgentId: "steve" }));
    });

    it("tried again: READY, reason and finish cleared, a RETRIED event, back on the receiver's queue", async () => {
        await fail();
        await committed((tx) => service.continueTask(taskRow("f") as unknown as Task, "u-owner", tx));
        expect(taskRow("f").status).toBe(TaskStatus.READY);
        expect(taskRow("f").reason).toBeUndefined();
        expect(taskRow("f").doneAt).toBeUndefined();
        expect(rows(TaskEvent)).toContainEqual(expect.objectContaining({ taskId: "f", type: TaskEventType.RETRIED, byUserId: "u-owner" }));
        expect(sent).toContainEqual(expect.objectContaining({ agentId: "steve", id: "f" }));
    });

    it("a failed part of a bigger task isn't tried again here: its parent went on", async () => {
        await fail();
        Object.assign(taskRow("f"), { parentId: "p" });
        await expect(committed((tx) => service.continueTask(taskRow("f") as unknown as Task, "u-owner", tx))).rejects.toMatchObject({ name: "BAD_USER_INPUT" });
    });
});

describe("the console's tasks: a page at a time, by project, feature and time given", () => {
    beforeEach(() => {
        tables.get(Project)!.push({ id: "b", tenantId: "t1", name: "Backoffice", pmId: "steve", engineerIds: [] });
        const task = (id: string, createdAt: number, extra: Record<string, unknown> = {}) => ({ id, tenantId: "t1", ref: `ref-${id}`, kind: TaskKind.WORK, status: TaskStatus.READY, content: envelope, createdAt, ...extra });
        tables.set(Task, [
            ...Array.from({ length: 22 }, (_, at) => task(`a${at}`, 1_000 + at, { projectId: "a", tags: at % 2 ? ["checkout"] : [] })),
            task("b1", 5_000, { projectId: "b" }),
            task("none1", 6_000),
            task("none2", 7_000),
            task("other", 8_000, { tenantId: "t2" }),
        ]);
    });
    const ids = async (query: TaskPageQuery) => (await service.taskPage("t1", query)).tasks.map((task) => task.id);

    it("all of the company's, newest first, twenty to a page, with the total", async () => {
        const first = await service.taskPage("t1", {});
        expect(first).toMatchObject({ total: 25, page: 1 });
        expect(first.tasks.slice(0, 3).map((task) => task.id)).toEqual(["none2", "none1", "b1"]);
        expect(first.tasks).toHaveLength(TASKS_PER_PAGE);
        expect(await ids({ page: 2 })).toEqual(["a4", "a3", "a2", "a1", "a0"]);
    });

    it("work only: a question or help request is shown in the task it was asked from, not as a card", async () => {
        const asked = (id: string, kind: TaskKind, createdAt: number) => ({ id, tenantId: "t1", ref: `ref-${id}`, kind, status: TaskStatus.READY, parentId: "b1", content: envelope, createdAt });
        tables.get(Task)!.push(asked("asked", TaskKind.QUESTION, 9_000), asked("help", TaskKind.HELP, 9_500));
        const first = await service.taskPage("t1", {});
        expect(first.total).toBe(25);
        expect(first.tasks.map((row) => row.id)).not.toEqual(expect.arrayContaining(["asked"]));
        expect(first.tasks.map((row) => row.id)).not.toEqual(expect.arrayContaining(["help"]));
    });

    it("one project's, or those on no project", async () => {
        expect(await ids({ projectId: "b" })).toEqual(["b1"]);
        expect(await ids({ projectId: NO_PROJECT })).toEqual(["none2", "none1"]);
    });

    it("a feature, and a time range (both ends included)", async () => {
        expect(await ids({ projectId: "a", tag: "checkout", to: 1_005 })).toEqual(["a5", "a3", "a1"]);
        expect(await ids({ from: 5_000, to: 7_000 })).toEqual(["none2", "none1", "b1"]);
    });

    it("another company's project is not found", async () => {
        tables.get(Project)!.push({ id: "x", tenantId: "t2", name: "Theirs", pmId: "xavier", engineerIds: [] });
        await expect(service.taskPage("t1", { projectId: "x" })).rejects.toMatchObject({ name: "NOT_FOUND" });
    });
});

describe("the tenant owner marks a task done or cancelled", () => {
    const task = (id: string, status: TaskStatus, extra: Record<string, unknown> = {}) => ({ id, tenantId: "t1", ref: `ref-${id}`, kind: TaskKind.WORK, status, ownerAgentId: "minh", createdByAgentId: "steve", content: envelope, createdAt: 1, ...extra });
    beforeEach(() => {
        tables.set(Task, [
            task("review", TaskStatus.REVIEW),
            task("blocked", TaskStatus.BLOCKED),
            task("failed", TaskStatus.FAILED),
            task("ready", TaskStatus.READY),
            task("done", TaskStatus.DONE),
            //-- a tree under an order in review: open subtasks at two levels, one already done, a question asked
            task("order", TaskStatus.REVIEW, { ownerAgentId: "steve", createdByAgentId: "lisa" }),
            task("part1", TaskStatus.IN_PROGRESS, { parentId: "order", leaseToken: "l1", leaseUntil: Date.now() + 60_000 }),
            task("part2", TaskStatus.DONE, { parentId: "order" }),
            task("sub", TaskStatus.READY, { parentId: "part1" }),
            task("ask", TaskStatus.READY, { parentId: "part1", kind: TaskKind.QUESTION, ownerAgentId: "steve", createdByAgentId: "minh" }),
        ]);
    });
    const mark = (id: string, status: TaskStatus) => committed((tx) => service.markTask(taskRow(id) as unknown as Task, "u-owner", status, tx));

    it("in review, blocked or failed: done or cancelled, closed now, with who did it in the history", async () => {
        for (const [id, status] of [["review", TaskStatus.DONE], ["blocked", TaskStatus.CANCELLED], ["failed", TaskStatus.DONE]] as const) {
            await mark(id, status);
            expect(taskRow(id)).toMatchObject({ status });
            expect(taskRow(id).doneAt).toBeGreaterThan(0);
            expect(rows(TaskEvent)).toContainEqual(expect.objectContaining({ taskId: id, byUserId: "u-owner", type: status === TaskStatus.DONE ? TaskEventType.MARKED_DONE : TaskEventType.MARKED_CANCELLED }));
        }
    });

    it("nothing else is marked, and only as done or cancelled", async () => {
        await expect(mark("ready", TaskStatus.DONE)).rejects.toMatchObject({ name: "BAD_USER_INPUT" });
        await expect(mark("done", TaskStatus.CANCELLED)).rejects.toMatchObject({ name: "BAD_USER_INPUT" });
        await expect(mark("review", TaskStatus.READY)).rejects.toMatchObject({ name: "BAD_USER_INPUT" });
        expect(taskRow("review").status).toBe(TaskStatus.REVIEW);
    });

    it("cancelling cancels the open tasks below it, all the way down; done ones stay done", async () => {
        await mark("order", TaskStatus.CANCELLED);
        expect(["order", "part1", "sub", "ask"].map((id) => taskRow(id).status)).toEqual(Array(4).fill(TaskStatus.CANCELLED));
        expect(taskRow("part2").status).toBe(TaskStatus.DONE);
        //-- the subtask under way loses its lease: the engineer's run can't hand it in
        expect(taskRow("part1").leaseToken).toBeUndefined();
    });

    it("marking done leaves the subtasks alone", async () => {
        await mark("order", TaskStatus.DONE);
        expect(taskRow("part1").status).toBe(TaskStatus.IN_PROGRESS);
    });

    it("whatever waits on it is woken", async () => {
        tables.get(Task)!.push(task("parent", TaskStatus.WAITING, { ownerAgentId: "steve", waitingOn: ["blocked"] }));
        await mark("blocked", TaskStatus.DONE);
        expect(taskRow("parent")).toMatchObject({ status: TaskStatus.READY, waitingOn: [] });
        expect(sent).toContainEqual(expect.objectContaining({ agentId: "steve", id: "parent" }));
    });

    it("the board leaves out cancelled tasks; the list shows them", async () => {
        await mark("blocked", TaskStatus.CANCELLED);
        expect((await service.taskPage("t1", { hideCancelled: true })).tasks.map((row) => row.id)).not.toContain("blocked");
        expect((await service.taskPage("t1", {})).tasks.map((row) => row.id)).toContain("blocked");
    });
});

describe("what a person adds in a later message goes into the work they gave", () => {
    const sealed = { v: 1, wraps: [], body: "more" } as unknown as Envelope;
    const given = async () => (await committed((tx) => service.createTask(as(steve), work({ slackThread, giver: { userId: "u-owner" } }), tx))) as Task;

    it("the agent doing it replaces the description and records what was added", async () => {
        const task = await given();
        const added = { ref: ref(), envelope: sealed };
        await committed((tx) => service.addToTask(as(steve), task.id, { content: sealed, added }, tx));
        expect(taskRow(task.id).content).toBe(sealed);
        expect(rows(TaskEvent).find((event) => event.ref === added.ref)).toMatchObject({ type: TaskEventType.REVISED, byAgentId: "steve" });
    });

    it("only the agent doing it, only while open, and only work a person gave", async () => {
        const task = await given();
        await expect(committed((tx) => service.addToTask(as(lisa), task.id, { content: sealed, added: { ref: ref(), envelope: sealed } }, tx))).rejects.toMatchObject({ name: "ACCESS_DENIED" });
        taskRow(task.id).status = TaskStatus.DONE;
        await expect(committed((tx) => service.addToTask(as(steve), task.id, { content: sealed, added: { ref: ref(), envelope: sealed } }, tx))).rejects.toMatchObject({ name: "BAD_USER_INPUT" });
        Object.assign(taskRow(task.id), { status: TaskStatus.WAITING, createdByAgentId: "lisa", createdByUserId: undefined });
        await expect(committed((tx) => service.addToTask(as(steve), task.id, { content: sealed, added: { ref: ref(), envelope: sealed } }, tx))).rejects.toMatchObject({ name: "ACCESS_DENIED" });
    });
});

describe("workloads: when an engineer is free, for the PM's choice", () => {
    const now = 10 * 24 * 3600 * 1000;
    const work = (id: string, ownerAgentId: string, status: TaskStatus, extra: Record<string, unknown> = {}) => ({ id, tenantId: "t1", kind: TaskKind.WORK, ownerAgentId, status, ...extra });

    it("free at is the latest estimate, or the deadline of work not estimated yet; work in review holds nobody", async () => {
        tables.set(Task, [
            work("w1", "minh", TaskStatus.IN_PROGRESS, { estimate: now + 3000, deadline: now + 9000, createdAt: now - 500 }),
            work("w2", "minh", TaskStatus.READY, { deadline: now + 5000, createdAt: now - 100 }),
            work("w3", "minh", TaskStatus.REVIEW, { estimate: now + 99000, createdAt: now - 900 }),
            work("w4", "lan", TaskStatus.REVIEW, { estimate: now + 4000, createdAt: now - 300 }),
            work("w5", "lan", TaskStatus.DONE, { doneAt: now - 50, createdAt: now - 700 }),
        ]);

        const of = await service.workloads("t1", now);

        expect(of("minh").workload).toMatchObject({ freeAt: now + 5000, lastGivenAt: now - 100 });
        expect(of("lan").workload.freeAt).toBeUndefined();
        expect(of("lan").workload.lastGivenAt).toBe(now - 300);
        expect(of("lisa").workload).not.toHaveProperty("lastGivenAt");
    });
});
