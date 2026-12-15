import type { AbstractDbAdapter, ITransaction } from "@clairejs/orm";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import {
    Agent,
    AgentConnection,
    AgentJob,
    AgentMailbox,
    AgentStatus,
    ConnectionStatus,
    Connector,
    ConnectorAccess,
    ConnectorAuth,
    ConnectorKind,
    ConnectorStatus,
    type CreateConnectorBody,
    type Envelope,
    KeySyncKind,
    MAX_AGENT_MAILBOXES,
    Project,
    ProjectConnector,
    Role,
    SignInState,
    type Tenant,
} from "common";

import { config } from "../src/config/config";
import type { AgentCaller } from "../src/services/agent-loop-service";
import type { AgentKeyService } from "../src/services/agent-key-service";
import { AgentJobService } from "../src/services/agent-job-service";
import { AgentMailboxService } from "../src/services/agent-mailbox-service";
import { ConnectorService } from "../src/services/connector-service";
import { KeySyncService } from "../src/services/key-sync-service";

type Row = Record<string, unknown> & { id: string };
type Condition = Record<string, unknown>;

const matches = (row: Row, condition: Condition): boolean =>
    Object.entries(condition).every(([op, value]) => {
        if (op === "_and") return (value as Condition[]).every((part) => matches(row, part));
        if (op === "_or") return (value as Condition[]).some((part) => matches(row, part));
        return Object.entries(value as Record<string, unknown>).every(([field, expected]) => {
            if (op === "_eq") return row[field] === expected;
            if (op === "_in") return (expected as unknown[]).includes(row[field]);
            return false;
        });
    });

const fakeDb = (tables: Map<unknown, Row[]>) => {
    let next = 0;
    const repo = (model: unknown) => {
        if (!tables.has(model)) tables.set(model, []);
        const rows = tables.get(model)!;
        const apply = (row: Row, update: Record<string, unknown>) => {
            for (const [key, value] of Object.entries(update)) {
                if (value === null) delete row[key];
                else row[key] = value;
            }
        };
        return {
            getOne: async (condition: Condition) => rows.find((row) => matches(row, condition)),
            getById: async (id: string) => rows.find((row) => row.id === id),
            getByIds: async (ids: string[]) => rows.filter((row) => ids.includes(row.id)),
            getRecords: async (condition: Condition) => rows.filter((row) => matches(row, condition)),
            createOne: async (values: Record<string, unknown>) => {
                const row = { id: `row-${++next}`, createdAt: 1000 + next, ...values };
                rows.push(row);
                return row;
            },
            updateById: async (id: string, update: Record<string, unknown>) => {
                const row = rows.find((other) => other.id === id);
                if (row) apply(row, update);
            },
            updateMany: async (condition: Condition, update: Record<string, unknown>) => {
                for (const row of rows.filter((other) => matches(other, condition))) apply(row, update);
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

const envelope = (nonce: string, wraps: string[] = ["tenant"]): Envelope =>
    ({ v: 1, nonce, body: "b", wraps: wraps.map((to) => ({ to, enc: "e", key: "w" })) }) as unknown as Envelope;
const tenant = { id: "t1", ownerId: "u-owner" } as Tenant;
const tx = {} as ITransaction;
const ref = (n: number) => `ref-${String(n).padStart(16, "0")}`;

let tables: Map<unknown, Row[]>;
let connectors: ConnectorService;
let mailboxes: AgentMailboxService;

const agent = (id: string) => tables.get(Agent)!.find((row) => row.id === id) as unknown as Agent;
const card = async (agentId: string, connectorId: string) =>
    (await connectors.offeredTo("t1", agent(agentId))).find((item) => item.id === connectorId);

const imapBody = (overrides: Partial<CreateConnectorBody> = {}): CreateConnectorBody => ({
    ref: ref(1),
    name: "My inbox",
    catalogId: "imap",
    auth: ConnectorAuth.SHARED,
    //-- whatever the form sends: an inbox has no role access
    secretaryAccess: ConnectorAccess.READ_WRITE,
    pmAccess: ConnectorAccess.READ,
    engineerAccess: ConnectorAccess.READ,
    details: envelope("mail-d"),
    ...overrides,
});

beforeEach(() => {
    tables = new Map<unknown, Row[]>([
        [
            Agent,
            [
                { id: "sara", tenantId: "t1", name: "Sara", role: Role.SECRETARY, status: AgentStatus.AVAILABLE },
                {
                    id: "steve",
                    tenantId: "t1",
                    name: "Steve",
                    role: Role.PROJECT_MANAGER,
                    status: AgentStatus.AVAILABLE,
                },
                { id: "minh", tenantId: "t1", name: "Minh", role: Role.ENGINEER, status: AgentStatus.AVAILABLE },
            ],
        ],
        [Project, [{ id: "p1", tenantId: "t1", pmId: "steve", engineerIds: ["minh"] }]],
        [
            Connector,
            [
                {
                    id: "notion",
                    tenantId: "t1",
                    ref: "notion-ref",
                    name: "Notion",
                    kind: ConnectorKind.NOTION,
                    catalogId: "notion",
                    auth: ConnectorAuth.SHARED,
                    status: ConnectorStatus.ACTIVE,
                    secretaryAccess: ConnectorAccess.READ,
                    pmAccess: ConnectorAccess.READ,
                    engineerAccess: ConnectorAccess.READ,
                    details: envelope("n-d"),
                    signInState: SignInState.NOT_SIGNED_IN,
                    tokenVersion: 0,
                    createdAt: 1,
                },
            ],
        ],
        [ProjectConnector, []],
    ]);
    const db = fakeDb(tables);
    connectors = new ConnectorService(db);
    mailboxes = new AgentMailboxService(db);
});

describe("an IMAP connector", () => {
    it("is added without a secretary, with no role access", async () => {
        tables.set(Agent, []);
        const created = await connectors.create("t1", imapBody(), tx);
        expect(created).toMatchObject({
            kind: ConnectorKind.IMAP,
            secretaryAccess: ConnectorAccess.NONE,
            pmAccess: ConnectorAccess.NONE,
            engineerAccess: ConnectorAccess.NONE,
        });
    });

    it("reaches no agent until it is given, then only that agent, read-only", async () => {
        const created = await connectors.create("t1", imapBody(), tx);
        expect(await card("sara", created.id)).toBeUndefined();
        await mailboxes.add(agent("steve"), created.id, tx);
        expect(await card("sara", created.id)).toBeUndefined();
        expect(await card("minh", created.id)).toBeUndefined();
        const offered = await card("steve", created.id);
        expect(offered).toMatchObject({ access: ConnectorAccess.READ, details: envelope("mail-d") });
        expect(offered).not.toHaveProperty("keeper");
        expect(offered).not.toHaveProperty("serverUrl");
    });

    it("keeps its role access at none when edited, and new settings are tested again", async () => {
        const created = await connectors.create("t1", imapBody(), tx);
        await mailboxes.add(agent("steve"), created.id, tx);
        await connectors.report("t1", agent("steve"), created.id, { status: ConnectionStatus.CONNECTED });
        await connectors.update(
            "t1",
            created.id,
            { secretaryAccess: ConnectorAccess.READ, details: envelope("mail-d2") },
            tx,
        );
        const row = tables.get(Connector)!.find((item) => item.id === created.id)!;
        expect(row.secretaryAccess).toBe(ConnectorAccess.NONE);
        expect(row.details).toEqual(envelope("mail-d2"));
        expect(tables.get(AgentConnection)!.filter((item) => item.connectorId === created.id)).toEqual([]);
    });

    it("isn't given to a project", async () => {
        const created = await connectors.create("t1", imapBody(), tx);
        await expect(connectors.addToProject("t1", "p1", { connectorId: created.id }, tx)).rejects.toMatchObject({
            name: "BAD_USER_INPUT",
        });
    });

    it("is sealed by key sync for the agents it is given to only", async () => {
        const created = await connectors.create("t1", imapBody(), tx);
        await mailboxes.add(agent("minh"), created.id, tx);
        const keys = ["sara", "steve", "minh"].map((agentId) => ({ agentId, keyId: `${agentId}-key` }));
        const sync = new KeySyncService(
            fakeDb(tables),
            { list: async () => keys } as unknown as AgentKeyService,
            connectors,
        );
        const { items } = await sync.pending("t1");
        const item = items.find((entry) => entry.kind === KeySyncKind.CONNECTOR && entry.id === created.id);
        expect(item?.missing).toEqual(["minh-key"]);
    });

    it("a computer's report on it says it is an inbox; another connector's doesn't", async () => {
        const created = await connectors.create("t1", imapBody(), tx);
        await mailboxes.add(agent("steve"), created.id, tx);
        expect(
            await connectors.report("t1", agent("steve"), created.id, {
                status: ConnectionStatus.FAILED,
                error: "auth",
            }),
        ).toBe(true);
        tables.set(ProjectConnector, [{ id: "pc", tenantId: "t1", projectId: "p1", connectorId: "notion" }]);
        expect(await connectors.report("t1", agent("steve"), "notion", { status: ConnectionStatus.CONNECTED })).toBe(
            false,
        );
    });

    it("goes from every agent when removed", async () => {
        const created = await connectors.create("t1", imapBody(), tx);
        await mailboxes.add(agent("steve"), created.id, tx);
        await connectors.remove("t1", created.id, tx);
        expect(tables.get(AgentMailbox)).toEqual([]);
        expect(await mailboxes.list("steve")).toEqual([]);
    });
});

describe("a Google Chat read connector", () => {
    const chatBody = (): CreateConnectorBody => ({ ...imapBody(), name: "My chat", catalogId: "google-chat-read", details: envelope("chat-d") });

    afterEach(() => {
        delete config.GOOGLE_CHAT_CLIENT_SECRET;
    });

    it("is kept by the secretary with our client's secret, and read only by the agents it is given to", async () => {
        config.GOOGLE_CHAT_CLIENT_SECRET = "the-secret";
        const created = await connectors.create("t1", chatBody(), tx);
        expect(created).toMatchObject({ kind: ConnectorKind.GOOGLE_CHAT_READ, secretaryAccess: ConnectorAccess.NONE, pmAccess: ConnectorAccess.NONE });
        const kept = await card("sara", created.id);
        expect(kept).toMatchObject({ keeper: true, access: ConnectorAccess.NONE, signIn: { client: "catalog", clientSecret: "the-secret" }, readers: [] });
        expect(await card("steve", created.id)).toBeUndefined();
        await mailboxes.add(agent("steve"), created.id, tx);
        expect((await card("sara", created.id))?.readers).toEqual(["steve"]);
        const offered = await card("steve", created.id);
        expect(offered).toMatchObject({ access: ConnectorAccess.READ });
        expect(offered).not.toHaveProperty("signIn");
        expect(JSON.stringify(offered)).not.toContain("the-secret");
        expect(await card("minh", created.id)).toBeUndefined();
    });

    it("gives no secret when the platform has none", async () => {
        const created = await connectors.create("t1", chatBody(), tx);
        expect((await card("sara", created.id))?.signIn).not.toHaveProperty("clientSecret");
    });

    it("needs a secretary to be added", async () => {
        tables.set(Agent, []);
        await expect(connectors.create("t1", chatBody(), tx)).rejects.toMatchObject({ name: "SECRETARY_REQUIRED" });
    });

    it("is listed among the agent's given connectors with its kind", async () => {
        const created = await connectors.create("t1", chatBody(), tx);
        await mailboxes.add(agent("steve"), created.id, tx);
        expect(await mailboxes.list("steve", tx)).toMatchObject([{ connectorId: created.id, name: "My chat", kind: ConnectorKind.GOOGLE_CHAT_READ }]);
    });
});

describe("an agent's inboxes", () => {
    it("lists each with how its login went", async () => {
        const created = await connectors.create("t1", imapBody(), tx);
        await mailboxes.add(agent("steve"), created.id, tx);
        expect(await mailboxes.list("steve")).toEqual([
            expect.objectContaining({ connectorId: created.id, name: "My inbox" }),
        ]);
        expect((await mailboxes.list("steve"))[0]).not.toHaveProperty("status");
        await connectors.report("t1", agent("steve"), created.id, { status: ConnectionStatus.FAILED, error: "auth" });
        expect((await mailboxes.list("steve"))[0]).toMatchObject({ status: ConnectionStatus.FAILED, error: "auth" });
        //-- connected again: the failure's category goes with it
        await connectors.report("t1", agent("steve"), created.id, { status: ConnectionStatus.CONNECTED });
        expect((await mailboxes.list("steve"))[0]).toMatchObject({ status: ConnectionStatus.CONNECTED });
        expect((await mailboxes.list("steve"))[0].error).toBeFalsy();
    });

    it("are IMAP connectors of the company, once each, at most a few", async () => {
        await expect(mailboxes.add(agent("steve"), "notion", tx)).rejects.toMatchObject({ name: "BAD_USER_INPUT" });
        await expect(mailboxes.add(agent("steve"), "nope", tx)).rejects.toMatchObject({ name: "NOT_FOUND" });
        const created = await connectors.create("t1", imapBody(), tx);
        await mailboxes.add(agent("steve"), created.id, tx);
        await expect(mailboxes.add(agent("steve"), created.id, tx)).rejects.toMatchObject({ name: "BAD_USER_INPUT" });
        for (let n = 2; n <= MAX_AGENT_MAILBOXES; n++) {
            const more = await connectors.create("t1", imapBody({ ref: ref(n) }), tx);
            await mailboxes.add(agent("steve"), more.id, tx);
        }
        const extra = await connectors.create("t1", imapBody({ ref: ref(50) }), tx);
        await expect(mailboxes.add(agent("steve"), extra.id, tx)).rejects.toMatchObject({ name: "BAD_USER_INPUT" });
    });

    it("taken back: the agent no longer gets it, and its report goes", async () => {
        const created = await connectors.create("t1", imapBody(), tx);
        const [given] = await (async () => {
            await mailboxes.add(agent("steve"), created.id, tx);
            return mailboxes.list("steve");
        })();
        await connectors.report("t1", agent("steve"), created.id, { status: ConnectionStatus.CONNECTED });
        await expect(mailboxes.remove("minh", given.id, tx)).rejects.toMatchObject({ name: "NOT_FOUND" });
        await mailboxes.remove("steve", given.id, tx);
        expect(await card("steve", created.id)).toBeUndefined();
        expect(tables.get(AgentConnection)).toEqual([]);
    });
});

describe("a job's state", () => {
    it("is saved sealed for the agent's own job, replacing the last, without changing the jobs' version", async () => {
        const db = fakeDb(tables);
        const jobs = new AgentJobService(db);
        tables.set(AgentJob, [
            {
                id: "j1",
                tenantId: "t1",
                agentId: "steve",
                cron: "0 8 * * *",
                timezone: "UTC",
                giver: { userId: "u-owner" },
                content: envelope("c"),
                enabled: true,
                state: envelope("old"),
            },
        ]);
        agent("steve").jobsVersion = 7;
        const caller = (id: string): AgentCaller => ({ agent: agent(id), tenant });
        await jobs.saveState(caller("steve"), "j1", envelope("new"), tx);
        expect(tables.get(AgentJob)![0].state).toEqual(envelope("new"));
        expect(agent("steve").jobsVersion).toBe(7);
        expect((await jobs.list(caller("steve"))).jobs[0].state).toEqual(envelope("new"));
        await expect(jobs.saveState(caller("minh"), "j1", envelope("x"), tx)).rejects.toMatchObject({
            name: "NOT_FOUND",
        });
        await expect(
            jobs.saveState(caller("steve"), "j1", { nonce: "n" } as unknown as Envelope, tx),
        ).rejects.toMatchObject({ name: "BAD_USER_INPUT" });
    });
});
