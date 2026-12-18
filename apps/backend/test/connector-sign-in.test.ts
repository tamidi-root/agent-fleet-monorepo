import type { AbstractDbAdapter, ITransaction } from "@clairejs/orm";
import { beforeEach, describe, expect, it } from "vitest";

import {
    Agent,
    AgentStatus,
    Connector,
    ConnectorAccess,
    ConnectorAuth,
    ConnectorKind,
    ConnectorRequest,
    ConnectorRequestKind,
    ConnectorRequestStatus,
    ConnectorStatus,
    type CreateConnectorBody,
    type Envelope,
    KeySyncKind,
    Project,
    ProjectConnector,
    RealtimeEventType,
    Role,
    SignInState,
    type Tenant,
} from "common";

import type { AgentCaller } from "../src/services/agent-loop-service";
import type { AgentKeyService } from "../src/services/agent-key-service";
import { ConnectorRequestService } from "../src/services/connector-request-service";
import { ConnectorService } from "../src/services/connector-service";
import { KeySyncService } from "../src/services/key-sync-service";
import type { AgentWakeService } from "../src/services/realtime/agent-wake-service";
import type { RealtimeEventService } from "../src/services/realtime/realtime-event-service";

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
            deleteMany: async (condition: Condition) => {
                for (let at = rows.length - 1; at >= 0; at--) if (matches(rows[at], condition)) rows.splice(at, 1);
            },
        };
    };
    return { use: repo } as unknown as AbstractDbAdapter;
};

const envelope = (nonce: string, wraps: string[] = ["tenant"]): Envelope => ({ v: 1, nonce, body: "b", wraps: wraps.map((to) => ({ to, enc: "e", key: "w" })) }) as unknown as Envelope;
const tenant = { id: "t1", ownerId: "u-owner" } as Tenant;
const tx = {} as ITransaction;
const ref = (n: number) => `ref-${String(n).padStart(16, "0")}`;

let tables: Map<unknown, Row[]>;
let connectors: ConnectorService;
let requests: ConnectorRequestService;
//-- the agents told to read their config, call by call
let signalled: string[][];
//-- the events the tenant owner's consoles were sent
let published: string[];

const agent = (id: string) => tables.get(Agent)!.find((row) => row.id === id) as unknown as Agent;
const caller = (id: string): AgentCaller => ({ agent: agent(id), tenant });
const connector = (id: string) => tables.get(Connector)!.find((row) => row.id === id)!;
const card = async (agentId: string, connectorId: string) => (await connectors.offeredTo("t1", agent(agentId))).find((item) => item.id === connectorId);
const secretary = () => tables.get(Agent)!.find((row) => row.id === "sara")!;

const createBody = (overrides: Partial<CreateConnectorBody> = {}): CreateConnectorBody => ({
    ref: ref(90),
    name: "Notion",
    catalogId: "notion",
    auth: ConnectorAuth.SHARED,
    secretaryAccess: ConnectorAccess.READ,
    pmAccess: ConnectorAccess.READ,
    engineerAccess: ConnectorAccess.READ,
    details: envelope("d"),
    ...overrides,
});

beforeEach(() => {
    tables = new Map<unknown, Row[]>([
        [
            Agent,
            [
                { id: "sara", tenantId: "t1", name: "Sara", role: Role.SECRETARY, status: AgentStatus.AVAILABLE },
                { id: "steve", tenantId: "t1", name: "Steve", role: Role.PROJECT_MANAGER, status: AgentStatus.AVAILABLE },
                { id: "tom", tenantId: "t1", name: "Tom", role: Role.PROJECT_MANAGER, status: AgentStatus.AVAILABLE },
                { id: "minh", tenantId: "t1", name: "Minh", role: Role.ENGINEER, status: AgentStatus.AVAILABLE },
            ],
        ],
        [Project, [{ id: "p1", tenantId: "t1", pmId: "steve", engineerIds: ["minh"] }, { id: "p2", tenantId: "t1", pmId: "tom", engineerIds: [] }]],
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
                    auth: ConnectorAuth.SHARED,
                    status: ConnectorStatus.ACTIVE,
                    secretaryAccess: ConnectorAccess.NONE,
                    pmAccess: ConnectorAccess.READ_WRITE,
                    engineerAccess: ConnectorAccess.GIT,
                    details: envelope("gh-d"),
                    client: envelope("gh-c"),
                    signInState: SignInState.NOT_SIGNED_IN,
                    tokenVersion: 0,
                    createdAt: 1,
                },
            ],
        ],
        //-- only p1 uses it: Tom's project doesn't
        [ProjectConnector, [{ id: "pc1", tenantId: "t1", projectId: "p1", connectorId: "gh" }]],
    ]);
    const db = fakeDb(tables);
    signalled = [];
    published = [];
    connectors = new ConnectorService(db);
    requests = new ConnectorRequestService(db, connectors, {
        configChanged: async ({ agentIds }: { agentIds?: string[] }) => {
            signalled.push(agentIds || []);
        },
    } as unknown as AgentWakeService, {
        publish: async (_tenantId: string, type: string) => {
            published.push(type);
        },
    } as unknown as RealtimeEventService);
});

describe("adding a connector", () => {
    it("with a sign-in needs an active secretary to keep it", async () => {
        secretary().status = AgentStatus.DEACTIVATED;
        await expect(connectors.create("t1", createBody(), tx)).rejects.toMatchObject({ name: "SECRETARY_REQUIRED" });
        secretary().status = AgentStatus.DELETED;
        await expect(connectors.create("t1", createBody(), tx)).rejects.toMatchObject({ name: "SECRETARY_REQUIRED" });
        secretary().status = AgentStatus.OFFLINE;
        const created = await connectors.create("t1", createBody(), tx);
        expect(created).toMatchObject({ signInState: SignInState.NOT_SIGNED_IN, tokenVersion: 0 });
        expect(created).not.toHaveProperty("secret");
    });

    it("is from the add form's choices only; GitHub needs no app of the tenant owner's", async () => {
        await expect(connectors.create("t1", createBody({ catalogId: "google-chat", auth: ConnectorAuth.PER_AGENT }), tx)).rejects.toMatchObject({ name: "BAD_USER_INPUT" });
        await expect(connectors.create("t1", createBody({ catalogId: "mcp-remote" }), tx)).rejects.toMatchObject({ name: "BAD_USER_INPUT" });
        const github = await connectors.create("t1", createBody({ catalogId: "github" }), tx);
        expect(github).not.toHaveProperty("client");
    });

    it("shows its sign-in to the console: state, expiry, client; hasSecret once a token is held", async () => {
        const [info] = await connectors.list("t1");
        expect(info).toMatchObject({ signInState: SignInState.NOT_SIGNED_IN, client: envelope("gh-c"), hasSecret: false });
        Object.assign(connector("gh"), { secret: envelope("tok"), tokenExpiresAt: 5000, signInState: SignInState.SIGNED_IN });
        expect((await connectors.list("t1"))[0]).toMatchObject({ signInState: SignInState.SIGNED_IN, tokenExpiresAt: 5000, hasSecret: true });
    });
});

describe("the console's requests to the secretary", () => {
    const exchange = (n: number) => ({ kind: ConnectorRequestKind.EXCHANGE, requestRef: ref(n), input: envelope(`code-${n}`) });

    it("a device sign-in is asked for without input, only for a connector that signs in with a code", async () => {
        const info = await requests.create("t1", "gh", { kind: ConnectorRequestKind.DEVICE, requestRef: ref(40) }, tx);
        expect(info).toMatchObject({ kind: ConnectorRequestKind.DEVICE, status: ConnectorRequestStatus.PENDING });
        //-- the code is asked for now; the sign-in waits on the secretary, not on the connector's state
        expect(connector("gh").signInState).toBe(SignInState.NOT_SIGNED_IN);
        await expect(requests.create("t1", "gh", { kind: ConnectorRequestKind.REGISTER, requestRef: ref(41), input: envelope("r") }, tx)).rejects.toMatchObject({ name: "BAD_USER_INPUT" });
    });

    it("an exchange waits for the secretary, which is told on its wake socket", async () => {
        const info = await requests.create("t1", "gh", exchange(1), tx);
        expect(info).toMatchObject({ kind: ConnectorRequestKind.EXCHANGE, status: ConnectorRequestStatus.PENDING, connectorId: "gh" });
        expect(connector("gh").signInState).toBe(SignInState.WAITING);
        expect(signalled).toEqual([["sara"]]);
        const stored = tables.get(ConnectorRequest)![0];
        expect((stored.expiresAt as number) - Date.now()).toBeGreaterThan(9 * 60 * 1000);
    });

    it("only the secretary lists and finishes them", async () => {
        const info = await requests.create("t1", "gh", exchange(1), tx);
        await expect(requests.pending(caller("steve"))).rejects.toMatchObject({ name: "ACCESS_DENIED" });
        await expect(requests.finish(caller("steve"), info.id, { status: ConnectorRequestStatus.DONE }, tx)).rejects.toMatchObject({ name: "ACCESS_DENIED" });
        secretary().status = AgentStatus.DEACTIVATED;
        await expect(requests.pending(caller("sara"))).rejects.toMatchObject({ name: "ACCESS_DENIED" });
        secretary().status = AgentStatus.AVAILABLE;
        expect(await requests.pending(caller("sara"))).toEqual([{ id: info.id, requestRef: ref(1), connectorId: "gh", connectorRef: "gh-ref", kind: ConnectorRequestKind.EXCHANGE, input: envelope("code-1") }]);
    });

    it("a failed exchange puts the sign-in back; a finished request can't be finished again", async () => {
        const first = await requests.create("t1", "gh", exchange(1), tx);
        await requests.finish(caller("sara"), first.id, { status: ConnectorRequestStatus.FAILED, error: "invalid_grant" }, tx);
        expect(connector("gh").signInState).toBe(SignInState.NOT_SIGNED_IN);
        expect(await requests.get("t1", "gh", first.id)).toMatchObject({ status: ConnectorRequestStatus.FAILED, error: "invalid_grant" });
        await expect(requests.finish(caller("sara"), first.id, { status: ConnectorRequestStatus.DONE }, tx)).rejects.toMatchObject({ name: "REQUEST_FINISHED" });
        expect(await requests.pending(caller("sara"))).toEqual([]);
        //-- once it held a token: signed in again
        connector("gh").secret = envelope("old");
        const second = await requests.create("t1", "gh", exchange(2), tx);
        await requests.finish(caller("sara"), second.id, { status: ConnectorRequestStatus.FAILED }, tx);
        expect(connector("gh").signInState).toBe(SignInState.NEEDS_SIGN_IN);
    });

    it("a personal access token only for a connector that takes one; it waits for the secretary, and a refusal puts the sign-in back", async () => {
        const token = (n: number) => ({ kind: ConnectorRequestKind.TOKEN, requestRef: ref(n), input: envelope(`token-${n}`) });
        await expect(requests.create("t1", "gh", token(50), tx)).rejects.toMatchObject({ name: "BAD_USER_INPUT" });
        tables.get(Connector)!.push({ ...connector("gh"), id: "pl", ref: "pl-ref", name: "Plane", kind: ConnectorKind.PLANE, catalogId: "plane", client: undefined });
        await expect(requests.create("t1", "pl", { kind: ConnectorRequestKind.TOKEN, requestRef: ref(51) }, tx)).rejects.toMatchObject({ name: "BAD_USER_INPUT" });
        const info = await requests.create("t1", "pl", token(52), tx);
        expect(info).toMatchObject({ kind: ConnectorRequestKind.TOKEN, status: ConnectorRequestStatus.PENDING });
        expect(connector("pl").signInState).toBe(SignInState.WAITING);
        await requests.finish(caller("sara"), info.id, { status: ConnectorRequestStatus.FAILED, error: "the server didn't take the token" }, tx);
        expect(connector("pl").signInState).toBe(SignInState.NOT_SIGNED_IN);
    });

    it("the whole sign-in: exchange, token saved, then a listing", async () => {
        const list = { kind: ConnectorRequestKind.LIST, requestRef: ref(3), pickerKey: "repositories" };
        await expect(requests.create("t1", "gh", list, tx)).rejects.toMatchObject({ name: "BAD_USER_INPUT" });
        const first = await requests.create("t1", "gh", exchange(1), tx);
        expect(await requests.saveToken(caller("sara"), "gh", { version: 0, secret: envelope("tok-1"), refresh: envelope("ref-1"), expiresAt: 9000, issuedAt: 1000 }, tx)).toBe(1);
        await requests.finish(caller("sara"), first.id, { status: ConnectorRequestStatus.DONE }, tx);
        expect(connector("gh")).toMatchObject({ signInState: SignInState.SIGNED_IN, tokenVersion: 1, secret: envelope("tok-1"), refresh: envelope("ref-1"), tokenExpiresAt: 9000, tokenIssuedAt: 1000 });
        expect(await requests.get("t1", "gh", first.id)).toMatchObject({ status: ConnectorRequestStatus.DONE });

        await expect(requests.create("t1", "gh", { ...list, pickerKey: "pages" }, tx)).rejects.toMatchObject({ name: "BAD_USER_INPUT" });
        const listing = await requests.create("t1", "gh", list, tx);
        expect(listing.pickerKey).toBe("repositories");
        const stored = tables.get(ConnectorRequest)!.find((row) => row.id === listing.id)!;
        expect((stored.expiresAt as number) - Date.now()).toBeLessThanOrEqual(5 * 60 * 1000);
        await requests.finish(caller("sara"), listing.id, { status: ConnectorRequestStatus.DONE, output: envelope("items") }, tx);
        expect(await requests.get("t1", "gh", listing.id)).toMatchObject({ status: ConnectorRequestStatus.DONE, output: envelope("items") });
    });

    it("one past its time is failed as expired, and the secretary no longer sees it", async () => {
        const info = await requests.create("t1", "gh", exchange(1), tx);
        tables.get(ConnectorRequest)![0].expiresAt = Date.now() - 1;
        expect(await requests.pending(caller("sara"))).toEqual([]);
        expect(await requests.get("t1", "gh", info.id)).toMatchObject({ status: ConnectorRequestStatus.FAILED, error: "expired" });
        expect(tables.get(ConnectorRequest)![0]).toMatchObject({ status: ConnectorRequestStatus.FAILED, error: "expired" });
        expect(connector("gh").signInState).toBe(SignInState.NOT_SIGNED_IN);
    });

    it("moves the secretary's config version while one waits", async () => {
        expect(await requests.versionFor("t1", agent("sara"))).toBeUndefined();
        await requests.create("t1", "gh", exchange(1), tx);
        expect(await requests.versionFor("t1", agent("sara"))).toBeDefined();
        expect(await requests.versionFor("t1", agent("steve"))).toBeUndefined();
    });
});

describe("the token the secretary keeps", () => {
    it("is saved over the version it replaces only (409 otherwise), and the agents using it are told", async () => {
        await requests.saveToken(caller("sara"), "gh", { version: 0, secret: envelope("tok-1"), refresh: envelope("ref-1") }, tx);
        expect(signalled.at(-1)).toEqual(["steve", "minh"]);
        await expect(requests.saveToken(caller("sara"), "gh", { version: 0, secret: envelope("tok-2") }, tx)).rejects.toMatchObject({ name: "TOKEN_VERSION_CONFLICT", code: 409 });
        expect(connector("gh").secret).toEqual(envelope("tok-1"));
        //-- a refresh that didn't replace the refresh token keeps it
        await requests.saveToken(caller("sara"), "gh", { version: 1, secret: envelope("tok-2") }, tx);
        expect(connector("gh")).toMatchObject({ tokenVersion: 2, secret: envelope("tok-2"), refresh: envelope("ref-1") });
        await expect(requests.saveToken(caller("steve"), "gh", { version: 2, secret: envelope("tok-3") }, tx)).rejects.toMatchObject({ name: "ACCESS_DENIED" });
    });

    it("the secretary marks a sign-in lost, or saves a client it registered", async () => {
        await requests.setSignInState(caller("sara"), "gh", { state: SignInState.NEEDS_SIGN_IN }, tx);
        expect(connector("gh").signInState).toBe(SignInState.NEEDS_SIGN_IN);
        //-- the consoles hear it: the side menu's badge and the list show it at once
        expect(published).toEqual([RealtimeEventType.CONNECTORS]);
        await expect(requests.setSignInState(caller("sara"), "gh", { state: SignInState.SIGNED_IN }, tx)).rejects.toMatchObject({ name: "BAD_USER_INPUT" });
        await requests.setSignInState(caller("sara"), "gh", { state: SignInState.NEEDS_SIGN_IN, client: envelope("dyn") }, tx);
        expect(connector("gh").client).toEqual(envelope("dyn"));
        await expect(requests.setSignInState(caller("minh"), "gh", { state: SignInState.NEEDS_SIGN_IN }, tx)).rejects.toMatchObject({ name: "ACCESS_DENIED" });
    });
});

describe("runtime connector cards", () => {
    beforeEach(() => {
        Object.assign(connector("gh"), { secret: envelope("tok"), refresh: envelope("ref"), signInState: SignInState.SIGNED_IN, tokenVersion: 3, tokenExpiresAt: 9000, tokenIssuedAt: 1000 });
    });

    it("the secretary keeps every sign-in connector, even one it can't use", async () => {
        const sara = await card("sara", "gh");
        expect(sara).toMatchObject({ access: ConnectorAccess.NONE, keeper: true, client: envelope("gh-c"), refresh: envelope("ref"), secret: envelope("tok"), details: envelope("gh-d"), projects: [] });
        expect(sara?.signIn).toMatchObject({ client: "catalog", flow: "device" });
        expect(sara?.serverHeaders).toEqual({ "X-MCP-Toolsets": "context,repos,pull_requests,actions" });
        //-- paused: nobody keeps it
        connector("gh").status = ConnectorStatus.PAUSED;
        expect(await card("sara", "gh")).toBeUndefined();
    });

    it("the readers are the agents using its API now: not git-only engineers, not other projects' PMs", async () => {
        expect((await card("sara", "gh"))?.readers).toEqual(["steve"]);
        tables.get(ProjectConnector)!.push({ id: "pc2", tenantId: "t1", projectId: "p2", connectorId: "gh" });
        expect((await card("sara", "gh"))?.readers).toEqual(["steve", "tom"]);
        agent("tom").status = AgentStatus.DELETED;
        expect((await card("sara", "gh"))?.readers).toEqual(["steve"]);
    });

    it("other agents get the sign-in state and the catalog's checks, never the keeper's parts", async () => {
        const steve = await card("steve", "gh");
        expect(steve).toMatchObject({ access: ConnectorAccess.READ_WRITE, secret: envelope("tok"), signInState: SignInState.SIGNED_IN, tokenVersion: 3, tokenExpiresAt: 9000, tokenIssuedAt: 1000, serverUrl: "https://api.githubcopilot.com/mcp/" });
        expect(steve?.pickers?.map((picker) => picker.key)).toEqual(["repositories"]);
        expect(steve?.deniedArgs).toBeDefined();
        for (const key of ["keeper", "client", "refresh", "readers", "signIn", "identity", "secretEnv"]) expect(steve).not.toHaveProperty(key);
        //-- git only: the engineer's SSH key, never the token
        const minh = await card("minh", "gh");
        expect(minh?.access).toBe(ConnectorAccess.GIT);
        expect(minh).not.toHaveProperty("secret");
        expect(minh).not.toHaveProperty("refresh");
    });

    it("change when the token or the sign-in state does (the config's connectorsVersion follows them)", async () => {
        const before = JSON.stringify(await card("steve", "gh"));
        connector("gh").tokenVersion = 4;
        const after = JSON.stringify(await card("steve", "gh"));
        connector("gh").signInState = SignInState.NEEDS_SIGN_IN;
        expect(new Set([before, after, JSON.stringify(await card("steve", "gh"))]).size).toBe(3);
    });
});

describe("key sync for the keeper", () => {
    it("widens the client and the refresh token to the secretary, and the token to its readers", async () => {
        Object.assign(connector("gh"), { secret: envelope("tok"), refresh: envelope("ref") });
        const keys = ["sara", "steve", "tom", "minh"].map((agentId) => ({ agentId, keyId: `${agentId}-key` }));
        const sync = new KeySyncService(fakeDb(tables), { list: async () => keys } as unknown as AgentKeyService, connectors);
        const { items } = await sync.pending("t1");
        const of = (kind: KeySyncKind) => items.find((item) => item.kind === kind);
        expect(of(KeySyncKind.CONNECTOR_CLIENT)).toMatchObject({ id: "gh", connectorRef: "gh-ref", envelope: envelope("gh-c"), missing: ["sara-key"] });
        expect(of(KeySyncKind.CONNECTOR_REFRESH)).toMatchObject({ id: "gh", connectorRef: "gh-ref", envelope: envelope("ref"), missing: ["sara-key"] });
        expect(of(KeySyncKind.CONNECTOR_SECRET)?.missing.sort()).toEqual(["sara-key", "steve-key"]);
        expect(of(KeySyncKind.CONNECTOR)?.missing.sort()).toEqual(["minh-key", "sara-key", "steve-key"]);

        //-- the browser's answer is saved like the access token's
        const widened = envelope("ref", ["tenant", "sara-key"]);
        expect(await sync.apply("t1", [{ kind: KeySyncKind.CONNECTOR_REFRESH, id: "gh", envelope: widened }])).toBe(1);
        expect(connector("gh").refresh).toEqual(widened);
    });
});

describe("who gets a connector", () => {
    it("the secretary on her access alone, company-wide; a PM or engineer only through a project of theirs that uses it", async () => {
        connector("gh").secretaryAccess = ConnectorAccess.READ;
        tables.set(ProjectConnector, []);
        expect((await card("sara", "gh"))?.access).toBe(ConnectorAccess.READ);
        expect(await card("steve", "gh")).toBeUndefined();
        expect(await card("minh", "gh")).toBeUndefined();
        //-- none for her either when her access is none (she still keeps its sign-in)
        connector("gh").secretaryAccess = ConnectorAccess.NONE;
        expect((await card("sara", "gh"))?.access).toBe(ConnectorAccess.NONE);
    });
});
