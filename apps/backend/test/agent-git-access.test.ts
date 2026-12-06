import type { AbstractDbAdapter, ITransaction } from "@clairejs/orm";
import type { HttpRequest } from "@clairejs/server";
import { beforeEach, describe, expect, it } from "vitest";

import {
    Agent,
    AgentConnection,
    AgentGitKey,
    AgentStatus,
    ConnectionStatus,
    Connector,
    ConnectorAccess,
    ConnectorAuth,
    ConnectorKind,
    ConnectorScope,
    ConnectorStatus,
    type Envelope,
    KeySyncKind,
    Project,
    ProjectConnector,
    type ProjectEnvironment,
    Role,
    type Tenant,
} from "common";

import { AgentGitController } from "../src/controllers/agent-git-controller";
import type { ActivityService } from "../src/services/activity-service";
import { AgentGitKeyService } from "../src/services/agent-git-key-service";
import type { AgentKeyService } from "../src/services/agent-key-service";
import type { AgentLoopService } from "../src/services/agent-loop-service";
import type { AgentService } from "../src/services/agent-service";
import { ConnectorService } from "../src/services/connector-service";
import { KeySyncService } from "../src/services/key-sync-service";
import { checkEnvironments } from "../src/services/project-service";
import type { TenantService } from "../src/services/tenant-service";

type Row = Record<string, unknown> & { id: string };
type Condition = Record<string, unknown>;

//-- just enough of the ORM: _and / _or / _eq / _neq / _in
const matches = (row: Row, condition: Condition): boolean =>
    Object.entries(condition).every(([op, value]) => {
        if (op === "_and") return (value as Condition[]).every((part) => matches(row, part));
        if (op === "_or") return (value as Condition[]).some((part) => matches(row, part));
        return Object.entries(value as Record<string, unknown>).every(([field, expected]) => {
            if (op === "_eq") return row[field] === expected;
            if (op === "_neq") return row[field] !== expected;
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
    const transaction = { commit: async () => undefined, rollback: async () => undefined, getState: () => "EXECUTING" };
    return { use: repo, createTransaction: async () => transaction } as unknown as AbstractDbAdapter;
};

const envelope = (nonce: string, wraps: string[] = ["tenant"]): Envelope => ({ v: 1, nonce, body: "b", wraps: wraps.map((to) => ({ to, enc: "e", key: "w" })) }) as unknown as Envelope;
const tenant = { id: "t1", ownerId: "u-owner" } as Tenant;
const tx = {} as ITransaction;
const PUBLIC = "ssh-rsa AAAAB3NzaC1yc2EAAAADAQABAAACAQC7 minh@agents";
const PUBLIC_2 = "ssh-rsa AAAAB3NzaC1yc2EAAAADAQABAAACAQD9 minh@agents";
const ref = (n: number) => `ref-${String(n).padStart(16, "0")}`;
const request = {} as HttpRequest;

let tables: Map<unknown, Row[]>;
let db: AbstractDbAdapter;
let gitKeys: AgentGitKeyService;
let connectors: ConnectorService;
//-- who the console request is from, and which agent the runtime request is from
let userId: string;
let callerId: string;

const agent = (id: string) => tables.get(Agent)!.find((row) => row.id === id) as unknown as Agent;
const controller = () =>
    new AgentGitController(
        db,
        { requireMember: async () => ({ user: { id: userId, email: `${userId}@kmc.vn` }, tenant }) } as unknown as TenantService,
        {
            requireAgent: async (_tenantId: string, id: string) => {
                const found = agent(id);
                if (!found) throw Object.assign(new Error("Agent not found"), { name: "NOT_FOUND" });
                return found;
            },
        } as unknown as AgentService,
        gitKeys,
        connectors,
        { log: async () => undefined } as unknown as ActivityService,
        { caller: async () => ({ agent: agent(callerId), tenant }) } as unknown as AgentLoopService,
    );
const keyBody = (n: number, publicKey = PUBLIC) => ({ ref: ref(n), publicKey, privateKey: envelope(`k${n}`) });

beforeEach(() => {
    tables = new Map<unknown, Row[]>([
        [
            Agent,
            [
                { id: "minh", tenantId: "t1", name: "Minh", role: Role.ENGINEER, status: AgentStatus.AVAILABLE },
                { id: "lan", tenantId: "t1", name: "Lan", role: Role.ENGINEER, status: AgentStatus.AVAILABLE },
                { id: "steve", tenantId: "t1", name: "Steve", role: Role.PROJECT_MANAGER, status: AgentStatus.AVAILABLE },
                { id: "tom", tenantId: "t1", name: "Tom", role: Role.PROJECT_MANAGER, status: AgentStatus.AVAILABLE },
            ],
        ],
        [Project, [{ id: "p1", tenantId: "t1", pmId: "steve", engineerIds: ["minh"] }, { id: "p2", tenantId: "t1", pmId: "tom", engineerIds: ["lan"] }]],
        [
            Connector,
            [
                {
                    id: "gh",
                    tenantId: "t1",
                    ref: "gh-ref",
                    name: "GitHub",
                    kind: ConnectorKind.GITHUB,
                    catalogId: "github",
                    scope: ConnectorScope.PROJECTS,
                    auth: ConnectorAuth.PER_AGENT,
                    status: ConnectorStatus.ACTIVE,
                    secretaryAccess: ConnectorAccess.NONE,
                    pmAccess: ConnectorAccess.READ_WRITE,
                    engineerAccess: ConnectorAccess.GIT,
                    createdAt: 1,
                },
                {
                    id: "jira",
                    tenantId: "t1",
                    ref: "jira-ref",
                    name: "Jira",
                    kind: ConnectorKind.JIRA,
                    catalogId: "jira",
                    scope: ConnectorScope.PROJECTS,
                    auth: ConnectorAuth.PER_AGENT,
                    status: ConnectorStatus.ACTIVE,
                    secretaryAccess: ConnectorAccess.READ,
                    pmAccess: ConnectorAccess.READ_WRITE,
                    engineerAccess: ConnectorAccess.READ_WRITE,
                    createdAt: 2,
                },
            ],
        ],
        [ProjectConnector, [{ id: "pc1", tenantId: "t1", projectId: "p1", connectorId: "gh" }, { id: "pc2", tenantId: "t1", projectId: "p2", connectorId: "gh" }]],
    ]);
    db = fakeDb(tables);
    gitKeys = new AgentGitKeyService(db);
    connectors = new ConnectorService(db);
    userId = "u-owner";
    callerId = "minh";
});

describe("an engineer's git key", () => {
    it("is made, marked added and removed by the tenant owner only", async () => {
        userId = "u-member";
        await expect(controller().setGitKey(request, { id: "minh" }, keyBody(1))).rejects.toMatchObject({ name: "ACCESS_DENIED" });
        await gitKeys.set(agent("minh"), keyBody(1));
        await expect(controller().updateGitKey(request, { id: "minh" }, { addedGithub: true })).rejects.toMatchObject({ name: "ACCESS_DENIED" });
        await expect(controller().removeGitKey(request, { id: "minh" })).rejects.toMatchObject({ name: "ACCESS_DENIED" });
        expect(tables.get(AgentGitKey)).toHaveLength(1);
        expect(tables.get(AgentGitKey)![0].addedGithub).toBe(false);
    });

    it("is one per agent: made again, it replaces the old one and keeps its public half to remove", async () => {
        const first = await gitKeys.set(agent("minh"), keyBody(1));
        expect(first).toMatchObject({ agentId: "minh", publicKey: PUBLIC, addedGithub: false, addedAzure: false, toRemove: false });
        await gitKeys.update("minh", { addedGithub: true, addedAzure: true });
        const second = await gitKeys.set(agent("minh"), keyBody(2, PUBLIC_2));
        expect(tables.get(AgentGitKey)).toHaveLength(1);
        expect(second).toMatchObject({ ref: ref(2), publicKey: PUBLIC_2, privateKey: envelope("k2"), addedGithub: false, addedAzure: false, previousPublicKey: PUBLIC });
        const cleared = await gitKeys.update("minh", { previousRemoved: true, addedAzure: true });
        expect(cleared.previousPublicKey).toBeUndefined();
        expect(cleared.addedAzure).toBe(true);
    });

    it("is checked: an OpenSSH ssh-rsa line, a fresh ref, a sealed private half", async () => {
        await expect(gitKeys.set(agent("minh"), keyBody(1, "ssh-ed25519 AAAAC3Nz"))).rejects.toMatchObject({ name: "BAD_USER_INPUT" });
        await expect(gitKeys.set(agent("minh"), { ...keyBody(1), ref: "short" })).rejects.toMatchObject({ name: "BAD_USER_INPUT" });
        await gitKeys.set(agent("minh"), keyBody(1));
        await expect(gitKeys.set(agent("lan"), keyBody(1))).rejects.toMatchObject({ name: "BAD_USER_INPUT" });
    });

    it("is an engineer's: a PM uses its own identity on the host", async () => {
        await expect(controller().setGitKey(request, { id: "steve" }, keyBody(1))).rejects.toMatchObject({ name: "BAD_USER_INPUT" });
    });

    it("reaches only its own agent's runtime, and not once it is to be removed", async () => {
        await gitKeys.set(agent("minh"), keyBody(1));
        callerId = "minh";
        const own = await controller().runtimeGitKey(request);
        expect(JSON.stringify(own)).toContain(ref(1));
        callerId = "lan";
        const other = await controller().runtimeGitKey(request);
        expect(JSON.stringify(other)).not.toContain(ref(1));
        expect(await gitKeys.forAgent("lan")).toBeNull();
        tables.get(AgentGitKey)![0].toRemove = true;
        expect(await gitKeys.forAgent("minh")).toBeNull();
    });

    it("moves the runtime's version when it changes or gets a reader", async () => {
        expect(await gitKeys.versionFor("minh")).toBeUndefined();
        await gitKeys.set(agent("minh"), keyBody(1));
        const made = await gitKeys.versionFor("minh");
        await gitKeys.update("minh", { addedGithub: true });
        const added = await gitKeys.versionFor("minh");
        tables.get(AgentGitKey)![0].privateKey = envelope("k1", ["tenant", "minh-key"]);
        const widened = await gitKeys.versionFor("minh");
        expect(new Set([made, added, widened]).size).toBe(3);
    });
});

describe("a PM's identity on a code host", () => {
    it("is set and removed by the tenant owner only", async () => {
        userId = "u-member";
        await expect(controller().setIdentity(request, { id: "steve", connectorId: "gh" }, { identity: envelope("i1") })).rejects.toMatchObject({ name: "ACCESS_DENIED" });
        await expect(controller().removeIdentity(request, { id: "steve", connectorId: "gh" })).rejects.toMatchObject({ name: "ACCESS_DENIED" });
        expect(tables.get(AgentConnection) || []).toEqual([]);
    });

    it("is a PM's, on GitHub or Azure DevOps only", async () => {
        await connectors.setIdentity("t1", agent("steve"), "gh", envelope("i1"), tx);
        await expect(connectors.setIdentity("t1", agent("minh"), "gh", envelope("i2"), tx)).rejects.toMatchObject({ name: "BAD_USER_INPUT" });
        await expect(connectors.setIdentity("t1", agent("steve"), "jira", envelope("i3"), tx)).rejects.toMatchObject({ name: "BAD_USER_INPUT" });
        expect(tables.get(AgentConnection)).toMatchObject([{ agentId: "steve", connectorId: "gh", status: ConnectionStatus.PENDING, identity: envelope("i1") }]);
        //-- set again: replaced whole, on the same connection
        await connectors.setIdentity("t1", agent("steve"), "gh", envelope("i4"), tx);
        expect(tables.get(AgentConnection)).toHaveLength(1);
        expect(tables.get(AgentConnection)![0].identity).toEqual(envelope("i4"));
    });

    it("reaches only its own agent's runtime, and is gone once removed", async () => {
        await connectors.setIdentity("t1", agent("steve"), "gh", envelope("steve-id"), tx);
        await connectors.setIdentity("t1", agent("tom"), "gh", envelope("tom-id"), tx);
        const steve = (await connectors.offeredTo("t1", agent("steve"))).find((item) => item.id === "gh");
        const tom = (await connectors.offeredTo("t1", agent("tom"))).find((item) => item.id === "gh");
        const minh = (await connectors.offeredTo("t1", agent("minh"))).find((item) => item.id === "gh");
        expect(steve?.identity).toEqual(envelope("steve-id"));
        expect(tom?.identity).toEqual(envelope("tom-id"));
        expect(minh?.identity).toBeUndefined();
        expect(minh?.access).toBe(ConnectorAccess.GIT);
        expect(steve?.skills).toEqual(["release-watch-github"]);
        await connectors.removeIdentity("t1", "steve", "gh", tx);
        expect((await connectors.offeredTo("t1", agent("steve"))).find((item) => item.id === "gh")?.identity).toBeUndefined();
        await expect(connectors.removeIdentity("t1", "steve", "gh", tx)).rejects.toMatchObject({ name: "NOT_FOUND" });
    });

    it("git-only access is for a code host", async () => {
        const body = { ref: "jira-ref-0123456789", name: "Jira 2", catalogId: "jira", scope: ConnectorScope.PROJECTS, auth: ConnectorAuth.PER_AGENT, secretaryAccess: ConnectorAccess.NONE, pmAccess: ConnectorAccess.READ, engineerAccess: ConnectorAccess.GIT, details: envelope("d") };
        await expect(connectors.create("t1", body, tx)).rejects.toMatchObject({ name: "BAD_USER_INPUT" });
        await connectors.create("t1", { ...body, ref: "gh-ref-0123456789abc", catalogId: "github" }, tx);
    });
});

describe("key sync for the agent's own secrets", () => {
    it("widens a git key and an identity to that agent's keys only", async () => {
        await gitKeys.set(agent("minh"), keyBody(1));
        await connectors.setIdentity("t1", agent("steve"), "gh", envelope("i1"), tx);
        const keys = [
            { agentId: "minh", keyId: "minh-key" },
            { agentId: "lan", keyId: "lan-key" },
            { agentId: "steve", keyId: "steve-key" },
        ];
        const sync = new KeySyncService(db, { list: async () => keys } as unknown as AgentKeyService, connectors);
        const { items } = await sync.pending("t1");
        expect(items.find((item) => item.kind === KeySyncKind.GIT_KEY)).toMatchObject({ agentId: "minh", gitKeyRef: ref(1), missing: ["minh-key"] });
        expect(items.find((item) => item.kind === KeySyncKind.AGENT_IDENTITY)).toMatchObject({ agentId: "steve", connectorRef: "gh-ref", missing: ["steve-key"] });
    });
});

describe("a project's environments", () => {
    const url = envelope("u");
    const production = (pmMayTest: boolean): ProjectEnvironment => ({ name: "production", url, pmMayTest });

    it("the tenant owner lets the PM test production", () => {
        expect(checkEnvironments([], [{ name: " Production ", url, pmMayTest: true }], true)).toEqual([production(true)]);
    });

    it("the PM sets them, but can't let itself test production", () => {
        expect(checkEnvironments([], [{ name: "staging", url, pmMayTest: true }, production(false)], false)).toEqual([{ name: "staging", url, pmMayTest: true }, production(false)]);
        expect(() => checkEnvironments([], [production(true)], false)).toThrow(expect.objectContaining({ name: "ACCESS_DENIED" }));
        expect(() => checkEnvironments([production(false)], [production(true)], false)).toThrow(expect.objectContaining({ name: "ACCESS_DENIED" }));
        //-- what the tenant owner allowed stays, and only the tenant owner takes it back
        expect(checkEnvironments([production(true)], [production(true)], false)).toEqual([production(true)]);
        expect(() => checkEnvironments([production(true)], [production(false)], false)).toThrow(expect.objectContaining({ name: "ACCESS_DENIED" }));
    });

    it("each has a name of its own and a sealed URL", () => {
        expect(() => checkEnvironments([], [{ name: "staging", url, pmMayTest: false }, { name: "STAGING", url, pmMayTest: false }], true)).toThrow(expect.objectContaining({ name: "BAD_USER_INPUT" }));
        expect(() => checkEnvironments([], [{ name: "my env", url, pmMayTest: false }], true)).toThrow(expect.objectContaining({ name: "BAD_USER_INPUT" }));
        expect(() => checkEnvironments([], [{ name: "dev", url: {} as Envelope, pmMayTest: false }], true)).toThrow(expect.objectContaining({ name: "BAD_USER_INPUT" }));
    });
});
