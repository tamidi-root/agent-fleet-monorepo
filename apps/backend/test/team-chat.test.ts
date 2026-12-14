import type { AbstractLogger } from "@clairejs/core";
import type { AbstractDbAdapter, ITransaction } from "@clairejs/orm";
import { beforeEach, describe, expect, it } from "vitest";

import { Agent, AgentStatus, type Envelope, InboxDelivery, Project, ProjectStatus, RelayMessage, Role, TeamChatRead, Tenant, teamThread } from "common";

import type { AgentKeyService } from "../src/services/agent-key-service";
import type { AgentQueueService } from "../src/services/agent-queue-service";
import { type AgentCaller, AgentLoopService } from "../src/services/agent-loop-service";
import type { AgentSpaceService } from "../src/services/agent-space-service";
import type { RealtimeEventService } from "../src/services/realtime/realtime-event-service";
import type { SessionService } from "../src/services/session-service";
import { TeamChatService } from "../src/services/team-chat-service";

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
const agent = (id: string, role: Role, status = AgentStatus.AVAILABLE) => ({ id, name: id, role, tenantId: "t1", status, computerId: "c" }) as unknown as Agent;
const lisa = agent("lisa", Role.SECRETARY);
const steve = agent("steve", Role.PROJECT_MANAGER);
const minh = agent("minh", Role.ENGINEER);
const lan = agent("lan", Role.ENGINEER);
const gone = agent("gone", Role.ENGINEER, AgentStatus.DEACTIVATED);
const as = (who: Agent): AgentCaller => ({ agent: who, tenant });
const thread = teamThread("a");

let tables: Map<unknown, Row[]>;
let events: { type: string; projectId?: string }[];
let loop: AgentLoopService;
let chat: TeamChatService;
let refs = 0;
const ref = () => `ref-${String(++refs).padStart(16, "0")}`;
const tx = { commit: async () => undefined } as unknown as ITransaction;
const rows = (model: unknown) => tables.get(model) || [];
const deliveredTo = (messageId: string) => rows(InboxDelivery).filter((row) => row.itemId === messageId).map((row) => row.agentId);

beforeEach(() => {
    tables = new Map<unknown, Row[]>([
        [Agent, [lisa, steve, minh, lan, gone].map((one) => ({ ...one }) as unknown as Row)],
        [Project, [{ id: "a", tenantId: "t1", name: "Shopfront", status: ProjectStatus.ACTIVE, pmId: "steve", engineerIds: ["minh", "gone"] }]],
    ]);
    events = [];
    const queues = { send: async () => undefined, delete: async () => undefined } as unknown as AgentQueueService;
    const realtime = { publish: async (_tenant: string, type: string, options?: { projectId?: string }) => void events.push({ type, projectId: options?.projectId }) } as unknown as RealtimeEventService;
    const logger = { error: () => undefined, warn: () => undefined, info: () => undefined } as unknown as AbstractLogger;
    const db = fakeDb(tables);
    loop = new AgentLoopService(db, queues, {} as SessionService, {} as AgentSpaceService, realtime, logger);
    const keys = { list: async () => [] } as unknown as AgentKeyService;
    chat = new TeamChatService(db, loop, keys, {} as AgentSpaceService, realtime);
});

describe("team chat: who is on it", () => {
    it("is the secretary, the PM and the engineers still on the team, in that order", async () => {
        const { members } = await chat.team("t1", "a");
        expect(members.map((member) => member.id)).toEqual(["lisa", "steve", "minh"]);
    });

    it("is another company's project: not found", async () => {
        await expect(chat.team("t2", "a")).rejects.toThrow();
    });
});

describe("team chat: a person writes", () => {
    it("goes to the agents mentioned", async () => {
        const message = await chat.send("t1", "u-owner", "a", { dedupeKey: ref(), envelope, mentionAgentIds: ["minh", "lisa", "minh"] }, tx);
        expect(message).toMatchObject({ threadKey: thread, fromUserId: "u-owner", toAgentIds: ["minh", "lisa"], mentionAgentIds: ["minh", "lisa"], projectId: "a" });
        expect(deliveredTo(message.id).sort()).toEqual(["lisa", "minh"]);
        expect(events).toContainEqual({ type: "TEAM_CHAT", projectId: "a" });
    });

    it("goes to the PM when it mentions no one", async () => {
        const message = await chat.send("t1", "u-owner", "a", { dedupeKey: ref(), envelope, mentionAgentIds: [] }, tx);
        expect(message.toAgentIds).toEqual(["steve"]);
        expect(message.mentionAgentIds).toBeUndefined();
        expect(deliveredTo(message.id)).toEqual(["steve"]);
    });

    it("can't mention an agent off the project, or one who left", async () => {
        await expect(chat.send("t1", "u-owner", "a", { dedupeKey: ref(), envelope, mentionAgentIds: ["lan"] }, tx)).rejects.toThrow();
        await expect(chat.send("t1", "u-owner", "a", { dedupeKey: ref(), envelope, mentionAgentIds: ["gone"] }, tx)).rejects.toThrow();
        expect(rows(RelayMessage)).toHaveLength(0);
    });

    it("sent again with the same key is the same message", async () => {
        const dedupeKey = ref();
        const first = await chat.send("t1", "u-owner", "a", { dedupeKey, envelope, mentionAgentIds: [] }, tx);
        const again = await chat.send("t1", "u-owner", "a", { dedupeKey, envelope, mentionAgentIds: [] }, tx);
        expect(again.id).toBe(first.id);
        expect(rows(RelayMessage)).toHaveLength(1);
    });
});

describe("team chat: an agent writes (relay/send)", () => {
    it("is said on the project, to the agents it mentions", async () => {
        const { id } = await loop.send(as(steve), { threadKey: thread, projectId: "a", toAgentIds: [], mentionAgentIds: ["minh"], dedupeKey: ref(), envelope }, tx);
        const message = rows(RelayMessage).find((row) => row.id === id)!;
        expect(message).toMatchObject({ toAgentIds: ["minh"], mentionAgentIds: ["minh"], projectId: "a" });
        expect(message.toUserIds).toBeUndefined();
        expect(deliveredTo(id)).toEqual(["minh"]);
        expect(events).toContainEqual({ type: "TEAM_CHAT", projectId: "a" });
    });

    it("may mention no one (an answer to the people in the console)", async () => {
        const { id } = await loop.send(as(minh), { threadKey: thread, projectId: "a", toAgentIds: [], toOwner: true, dedupeKey: ref(), envelope }, tx);
        expect(deliveredTo(id)).toEqual([]);
    });

    it("doesn't send to itself", async () => {
        const { id } = await loop.send(as(steve), { threadKey: thread, projectId: "a", toAgentIds: [], mentionAgentIds: ["steve", "minh"], dedupeKey: ref(), envelope }, tx);
        expect(deliveredTo(id)).toEqual(["minh"]);
    });

    it("is refused from an agent off the project, about another project, or mentioning someone off it", async () => {
        await expect(loop.send(as(lan), { threadKey: thread, projectId: "a", toAgentIds: [], dedupeKey: ref(), envelope }, tx)).rejects.toThrow();
        await expect(loop.send(as(steve), { threadKey: thread, projectId: "b", toAgentIds: [], dedupeKey: ref(), envelope }, tx)).rejects.toThrow();
        await expect(loop.send(as(steve), { threadKey: thread, projectId: "a", toAgentIds: [], mentionAgentIds: ["lan"], dedupeKey: ref(), envelope }, tx)).rejects.toThrow();
    });

    it("mentions only on a team chat", async () => {
        await expect(loop.send(as(steve), { threadKey: "th1", projectId: "a", toAgentIds: ["minh"], mentionAgentIds: ["minh"], dedupeKey: ref(), envelope }, tx)).rejects.toThrow();
    });
});

describe("team chat: an agent reads it (relay/since)", () => {
    beforeEach(() => {
        tables.set(RelayMessage, [
            { id: "m1", tenantId: "t1", threadKey: thread, fromUserId: "u-owner", toAgentIds: ["steve"], dedupeKey: "d1", envelope, createdAt: 1000 },
            { id: "m2", tenantId: "t1", threadKey: thread, fromAgentId: "steve", toAgentIds: ["minh"], dedupeKey: "d2", envelope, createdAt: 2000 },
            { id: "m3", tenantId: "t1", threadKey: thread, fromAgentId: "minh", toAgentIds: [], dedupeKey: "d3", envelope, createdAt: 3000 },
        ]);
    });

    it("everyone on the project reads all of it but its own", async () => {
        expect((await loop.relaySince(as(lisa), thread, 0)).map((message) => message.id)).toEqual(["m1", "m2", "m3"]);
        expect((await loop.relaySince(as(minh), thread, 1000)).map((message) => message.id)).toEqual(["m2"]);
    });

    it("an agent off the project can't read it", async () => {
        await expect(loop.relaySince(as(lan), thread, 0)).rejects.toThrow();
    });
});

describe("team chat: unread", () => {
    it("counts the agents' messages after the person last read it", async () => {
        tables.set(RelayMessage, [
            { id: "m1", tenantId: "t1", threadKey: thread, fromAgentId: "steve", toAgentIds: [], dedupeKey: "d1", envelope, createdAt: 1000 },
            { id: "m2", tenantId: "t1", threadKey: thread, fromUserId: "u-owner", toAgentIds: ["steve"], dedupeKey: "d2", envelope, createdAt: 2000 },
            { id: "m3", tenantId: "t1", threadKey: thread, fromAgentId: "steve", toAgentIds: [], dedupeKey: "d3", envelope, createdAt: 3000 },
            { id: "m4", tenantId: "t1", threadKey: thread, fromAgentId: "minh", toAgentIds: [], dedupeKey: "d4", envelope, createdAt: 4000 },
        ]);
        //-- never opened: after their own last message
        expect(await chat.unread("t1", "u-owner")).toEqual({ projects: [{ projectId: "a", count: 2 }] });
        //-- never opened, never wrote: all of it
        expect(await chat.unread("t1", "u-admin")).toEqual({ projects: [{ projectId: "a", count: 3 }] });
        tables.set(TeamChatRead, [{ id: "r1", tenantId: "t1", userId: "u-owner", projectId: "a", readAt: 3500 }]);
        expect(await chat.unread("t1", "u-owner")).toEqual({ projects: [{ projectId: "a", count: 1 }] });
    });
});

describe("team chat: the last tagged agent, kept on the server", () => {
    const body = (mentionAgentIds: string[]) => ({ dedupeKey: ref(), envelope, mentionAgentIds });
    const stored = () => rows(Project)[0].teamLastTaggedId;
    const reported = async () => (await chat.history("t1", "a")).lastTaggedId;

    it("is unset at first: history says nothing, an untagged message goes to the PM", async () => {
        expect(stored()).toBeUndefined();
        expect(await reported()).toBeUndefined();
        const { id } = await chat.send("t1", "u-owner", "a", body([]), tx);
        expect(deliveredTo(id)).toEqual(["steve"]);
        expect(stored()).toBeUndefined();
    });

    it("is set by a tag, replaced by a re-tag, and left alone by an untagged message (which follows it)", async () => {
        await chat.send("t1", "u-owner", "a", body(["minh"]), tx);
        expect(stored()).toBe("minh");
        expect(await reported()).toBe("minh");
        const untagged = await chat.send("t1", "u-owner", "a", body([]), tx);
        expect(deliveredTo(untagged.id)).toEqual(["minh"]);
        expect(stored()).toBe("minh");
        await chat.send("t1", "u-owner", "a", body(["lisa"]), tx);
        expect(await reported()).toBe("lisa");
    });

    it("is not derived from the messages: it holds with no message left in the thread", async () => {
        await chat.send("t1", "u-owner", "a", body(["minh"]), tx);
        tables.set(RelayMessage, []);
        expect(await reported()).toBe("minh");
        const { id } = await chat.send("t1", "u-owner", "a", body([]), tx);
        expect(deliveredTo(id)).toEqual(["minh"]);
    });

    it("goes back to the PM when the tagged agent has left the chat", async () => {
        rows(Project)[0].teamLastTaggedId = "gone";
        const { id } = await chat.send("t1", "u-owner", "a", body([]), tx);
        expect(deliveredTo(id)).toEqual(["steve"]);
    });
});
