import { mkdtempSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { LarkApi, LarkWorkspace, type LarkWorkspaceState } from "../src/chat/lark";
import { SlackApi, SlackWorkspace, type SlackWorkspaceState } from "../src/chat/slack";
import { type ChatAccount, type ChatItem, ChatStore } from "../src/chat/store";
import { ChatWatch, groupKey } from "../src/chat/watch";
import type { Logger } from "../src/log";

const silent: Logger = { info: () => undefined, warn: () => undefined, error: () => undefined };

//-- a fake Slack or Lark: answers by method / path, and records who asked
const fakeFetch = (answer: (url: string, body: URLSearchParams | undefined, token: string) => unknown, calls: { url: string; token: string; body?: URLSearchParams }[] = []) =>
    (async (input: string | URL | Request, init?: RequestInit) => {
        const url = String(input);
        const token = String((init?.headers as Record<string, string>)?.authorization || "").replace("Bearer ", "");
        const body = init?.body instanceof URLSearchParams ? init.body : undefined;
        calls.push({ url, token, body });
        return new Response(JSON.stringify(answer(url, body, token)), { status: 200, headers: { "content-type": "application/json" } });
    }) as typeof fetch;

describe("the chat store", () => {
    let dir: string;
    beforeEach(() => (dir = mkdtempSync(path.join(os.tmpdir(), "fleet-chat-"))));
    afterEach(() => rmSync(dir, { recursive: true, force: true }));

    it("keeps accounts with the computer's company, and messages once, oldest first, until done or given up", () => {
        const store = new ChatStore(dir, "tenant-a");
        store.register("agent1", [{ provider: "slack", connector: "c1", workspace: "T1", user: "U1", token: "xoxp-1" }]);
        expect(store.accounts().map((account) => [account.tenant, account.connector, account.user])).toEqual([["tenant-a", "c1", "U1"]]);
        expect(() => store.register("agent1", [{ provider: "slack", workspace: "T1", user: "U1", token: "x" }])).toThrow();

        const item = (id: string, at: number): ChatItem => ({ id, provider: "slack", connector: "c1", at, account: "U1", mentions: [], text: id, place: {} });
        store.put("agent1", item("b", 2));
        store.put("agent1", item("a", 1));
        store.put("agent1", item("a", 1));
        expect(store.items("agent1").map((each) => each.id)).toEqual(["a", "b"]);
        store.done("agent1", "a");
        expect([store.failed("agent1", "b"), store.failed("agent1", "b"), store.failed("agent1", "b")]).toEqual([1, 2, 3]);
        expect(store.items("agent1")).toEqual([]);

        store.register("agent1", []);
        expect(store.accounts()).toEqual([]);
    });

    it("an account not registered again for half an hour is left out", () => {
        const store = new ChatStore(dir, "t");
        store.register("agent1", [{ provider: "lark", connector: "c1", workspace: "tk", user: "ou_1", token: "u-1", domain: "https://open.larksuite.com" }]);
        expect(store.accounts(Date.now() + 31 * 60_000)).toEqual([]);
    });
});

const account = (user: string, token: string, extra: Partial<ChatAccount> = {}): ChatAccount =>
    ({ provider: "slack", connector: "c1", tenant: "t", workspace: "T1", user, token, agentId: `agent-${user}`, updatedAt: 0, store: undefined as unknown as ChatStore, ...extra }) as ChatAccount;

describe("a Slack workspace's watch", () => {
    it("hands each message to the agents here it is for, reading each conversation once", async () => {
        const now = 1_000_000_000;
        const calls: { url: string; token: string; body?: URLSearchParams }[] = [];
        let history: Record<string, unknown[]> = {};
        const later: Record<string, unknown[]> = {
            //-- newest first, as Slack answers
            C1: [
                { ts: "1000000.000400", user: "U9", text: "agents, anyone?" },
                { ts: "1000000.000300", user: "UB", text: "<@UA> can you check this?" },
                { ts: "1000000.000200", user: "U9", text: "<@UA> please look", thread_ts: undefined },
            ],
            D1: [{ ts: "1000000.000100", user: "U9", text: "hi Steve" }],
        };
        const fetchImpl = fakeFetch((url, body, token) => {
            if (url.endsWith("users.conversations")) return { ok: true, channels: token === "a" ? [{ id: "C1" }, { id: "D1", is_im: true }] : [{ id: "C1" }] };
            if (url.endsWith("conversations.history")) return { ok: true, messages: history[body!.get("channel")!] || [] };
            if (url.endsWith("conversations.replies")) {
                return { ok: true, messages: body!.get("ts") === "1000000.000200" ? [{ ts: "1000000.000200" }, { ts: "1000000.000500", user: "U9", text: "a follow-up" }] : [] };
            }
            return { ok: false, error: "unknown_method" };
        }, calls);
        const state: SlackWorkspaceState = { read: {}, threads: {} };
        const got: [string, string][] = [];
        const watch = new SlackWorkspace("T1", state, { api: new SlackApi(fetchImpl), deliver: (to, item) => got.push([to.user, item.text]), log: () => undefined, now: () => now });
        const steve = account("UA", "a");
        const lisa = account("UB", "b");
        await watch.tick([steve, lisa], 15_000);
        //-- first seen: read from now on
        expect(state.read).toEqual({ C1: "1000000.000000", D1: "1000000.000000" });
        expect(got).toEqual([]);
        history = later;
        await watch.tick([steve, lisa], 15_000);
        expect(got).toEqual([
            ["UA", "hi Steve"],
            ["UA", "<@UA> please look"],
            ["UA", "<@UA> can you check this?"],
            //-- the thread Steve was mentioned in is his: its replies reach him
            ["UA", "a follow-up"],
        ]);
        //-- each conversation read with one token, not once per agent
        expect(calls.filter((call) => call.url.endsWith("conversations.history") && call.body!.get("channel") === "C1")).toHaveLength(2);
        expect(calls.filter((call) => call.url.endsWith("conversations.history")).every((call) => call.token === "a" || call.body!.get("channel") === "C1")).toBe(true);
    });

    it("finds a mention inside a thread no agent here is in, once, and follows that thread from then on", async () => {
        let now = 1_000_000_000;
        const calls: { url: string; token: string; body?: URLSearchParams }[] = [];
        const match = (ts: string, extra: Record<string, unknown> = {}) => ({
            ts,
            user: "U9",
            text: "<@UA> can you take a look?",
            channel: { id: "C1" },
            permalink: `https://acme.slack.com/archives/C1/p${ts.replace(".", "")}?thread_ts=1000000.000100&cid=C1`,
            ...extra,
        });
        let replies: unknown[] = [];
        const fetchImpl = fakeFetch((url, body) => {
            if (url.endsWith("users.conversations")) return { ok: true, channels: [{ id: "C1" }] };
            if (url.endsWith("conversations.history")) return { ok: true, messages: [] };
            if (url.endsWith("conversations.replies")) return { ok: true, messages: replies };
            if (url.endsWith("search.messages")) {
                return {
                    ok: true,
                    messages: {
                        matches: [
                            match("1000000.000300"),
                            //-- a channel message: the history has it
                            match("1000000.000250", { permalink: "https://acme.slack.com/archives/C1/p1000000000250" }),
                            //-- older than the look-back
                            match("999000.000100"),
                        ],
                    },
                };
            }
            return { ok: false, error: "unknown_method" };
        }, calls);
        const state: SlackWorkspaceState = { read: {}, threads: {} };
        const got: [string, string, string | undefined][] = [];
        const watch = new SlackWorkspace("T1", state, { api: new SlackApi(fetchImpl), deliver: (to, item) => got.push([to.user, item.place.ts, item.place.threadTs]), log: () => undefined, now: () => now });
        const steve = account("UA", "a");
        await watch.tick([steve], 15_000);
        expect(got).toEqual([["UA", "1000000.000300", "1000000.000100"]]);
        expect(state.threads["C1:1000000.000100"]).toMatchObject({ read: "1000000.000300", agents: ["UA"] });
        //-- within the minute: no second search; after it, the same match isn't handed on again
        await watch.tick([steve], 15_000);
        now += 61_000;
        replies = [{ ts: "1000000.000100" }, { ts: "1000000.000300", user: "U9", text: "<@UA> can you take a look?" }, { ts: "1000000.000400", user: "U9", text: "any news?" }];
        await watch.tick([steve], 15_000);
        expect(calls.filter((call) => call.url.endsWith("search.messages"))).toHaveLength(2);
        expect(got).toEqual([
            ["UA", "1000000.000300", "1000000.000100"],
            //-- the thread is now his: its next reply comes through the thread reads
            ["UA", "1000000.000400", "1000000.000100"],
        ]);
    });

    it("searches newest first, a page at a time, only as far back as the look-back", async () => {
        const now = 1_000_000_000;
        const pages: number[] = [];
        //-- 250 mentions in the last minute, newest first
        const all = Array.from({ length: 250 }, (_, i) => ({ ts: (1_000_000 - i * 0.1).toFixed(6), user: "U9", text: "<@UA> hi", channel: { id: "C1" } }));
        const fetchImpl = fakeFetch((url, body) => {
            if (url.endsWith("users.conversations")) return { ok: true, channels: [] };
            if (url.endsWith("search.messages")) {
                const page = Number(body!.get("page"));
                pages.push(page);
                expect([body!.get("sort"), body!.get("sort_dir"), body!.get("count")]).toEqual(["timestamp", "desc", "100"]);
                return { ok: true, messages: { matches: all.slice((page - 1) * 100, page * 100) } };
            }
            return { ok: true, messages: [] };
        });
        const watch = new SlackWorkspace("T1", { read: {}, threads: {} }, { api: new SlackApi(fetchImpl), deliver: () => undefined, log: () => undefined, now: () => now });
        await watch.tick([account("UA", "a")], 15_000);
        expect(pages).toEqual([1, 2, 3]);
    });

    it("a reply in its thread that mentions only others isn't for the agent; a direct message always is", async () => {
        const now = 1_000_000_000;
        let history: Record<string, unknown[]> = {};
        let replies: unknown[] = [];
        const fetchImpl = fakeFetch((url, body) => {
            if (url.endsWith("users.conversations")) return { ok: true, channels: [{ id: "C1" }, { id: "D1", is_im: true }, { id: "G1", is_mpim: true }] };
            if (url.endsWith("conversations.history")) return { ok: true, messages: history[body!.get("channel")!] || [] };
            if (url.endsWith("conversations.replies")) return { ok: true, messages: replies };
            if (url.endsWith("search.messages")) return { ok: true, messages: { matches: [] } };
            return { ok: false };
        });
        const state: SlackWorkspaceState = { read: {}, threads: { "C1:1000000.000100": { read: "1000000.000100", activeAt: now, agents: ["UA"] } } };
        const got: string[] = [];
        const watch = new SlackWorkspace("T1", state, { api: new SlackApi(fetchImpl), deliver: (_, item) => got.push(item.text), log: () => undefined, now: () => now });
        const steve = account("UA", "a");
        await watch.tick([steve], 15_000);
        history = {
            D1: [{ ts: "1000000.000600", user: "U9", text: "<@U7> said you'd know" }],
            G1: [{ ts: "1000000.000500", user: "U9", text: "<@U7> lunch?" }, { ts: "1000000.000400", user: "U9", text: "morning all" }],
        };
        replies = [
            { ts: "1000000.000100" },
            { ts: "1000000.000200", user: "U9", text: "<@U7> did you push?" },
            { ts: "1000000.000300", user: "U9", text: "and the tests pass" },
        ];
        await watch.tick([steve], 15_000);
        expect(got.sort()).toEqual(["<@U7> said you'd know", "and the tests pass", "morning all"]);
    });

    it("another agent's direct message reaches the agent without a mention; its chatter in a channel doesn't", async () => {
        const now = 1_000_000_000;
        let history: Record<string, unknown[]> = {};
        const fetchImpl = fakeFetch((url, body) => {
            if (url.endsWith("users.conversations")) return { ok: true, channels: [{ id: "C1" }, { id: "D1", is_im: true }] };
            if (url.endsWith("conversations.history")) return { ok: true, messages: history[body!.get("channel")!] || [] };
            if (url.endsWith("search.messages")) return { ok: true, messages: { matches: [] } };
            return { ok: false };
        });
        const got: [string, string][] = [];
        const watch = new SlackWorkspace("T1", { read: {}, threads: {} }, { api: new SlackApi(fetchImpl), deliver: (to, item) => got.push([to.user, item.text]), log: () => undefined, now: () => now });
        //-- Lisa and Steve, both agents on this machine
        const agents = [account("UL", "l"), account("US", "s")];
        await watch.tick(agents, 15_000);
        history = {
            D1: [{ ts: "1000000.000600", user: "UL", text: "Steve, what is prochain's goal?" }],
            C1: [{ ts: "1000000.000500", user: "UL", text: "morning all" }],
        };
        await watch.tick(agents, 15_000);
        expect(got).toEqual([["US", "Steve, what is prochain's goal?"]]);
    });

    it("stops a method for as long as Slack's 429 says", async () => {
        let now = 1_000_000_000;
        let history = 0;
        const fetchImpl = (async (input: string | URL | Request) => {
            const url = String(input);
            if (url.endsWith("users.conversations")) return new Response(JSON.stringify({ ok: true, channels: [{ id: "D1", is_im: true }] }));
            if (url.endsWith("search.messages")) return new Response(JSON.stringify({ ok: true, messages: { matches: [] } }));
            history++;
            return new Response("{}", { status: 429, headers: { "retry-after": "30" } });
        }) as typeof fetch;
        const watch = new SlackWorkspace("T1", { read: { D1: "1.0" }, threads: {} }, { api: new SlackApi(fetchImpl), deliver: () => undefined, log: () => undefined, now: () => now });
        await watch.tick([account("UA", "a")], 15_000);
        await watch.tick([account("UA", "a")], 15_000);
        expect(history).toBe(1);
        now += 31_000;
        await watch.tick([account("UA", "a")], 15_000);
        expect(history).toBe(2);
    });
});

describe("a Lark workspace's watch", () => {
    it("direct chats, mentions and the agent's threads; another agent's chatter is left", async () => {
        const now = 1_000_000;
        const messages = [
            { message_id: "m1", create_time: "1000500", chat_id: "oc_g", sender: { id: "ou_x" }, msg_type: "text", body: { content: JSON.stringify({ text: "@_user_1 review?" }) }, mentions: [{ key: "@_user_1", id: { open_id: "ou_steve" }, name: "Steve" }] },
            { message_id: "m2", create_time: "1000600", sender: { id: "ou_x" }, root_id: "m1", msg_type: "text", body: { content: JSON.stringify({ text: "and the tests" }) } },
            { message_id: "m3", create_time: "1000700", sender: { id: "ou_lisa" }, msg_type: "text", body: { content: JSON.stringify({ text: "lunch?" }) } },
        ];
        const fetchImpl = fakeFetch((url) => {
            if (url.includes("/im/v1/chats?")) return { code: 0, data: { items: [{ chat_id: "oc_g" }] } };
            if (url.includes("/im/v1/chats/oc_g")) return { code: 0, data: { chat_mode: "group" } };
            if (url.includes("/im/v1/messages")) return { code: 0, data: { items: messages } };
            return { code: 99, msg: "unknown" };
        });
        const state: LarkWorkspaceState = { read: { oc_g: 1_000_000 }, threads: {} };
        const got: [string, string][] = [];
        const watch = new LarkWorkspace("tk", state, { api: new LarkApi(fetchImpl), deliver: (to, item) => got.push([to.user, item.text]), log: () => undefined, now: () => now });
        const lark = { provider: "lark" as const, domain: "https://open.larksuite.com", workspace: "tk" };
        await watch.tick([account("ou_steve", "s", lark), account("ou_lisa", "l", lark)]);
        expect(got).toEqual([
            ["ou_steve", "@Steve review?"],
            ["ou_steve", "and the tests"],
        ]);
        expect(state.read.oc_g).toBe(1000700);
    });
});

describe("a Lark thread reply that mentions only others", () => {
    it("isn't for the agent; one in a direct chat still is", async () => {
        const text = (value: string) => ({ msg_type: "text", body: { content: JSON.stringify({ text: value }) } });
        const byChat: Record<string, unknown[]> = {
            oc_g: [{ message_id: "m2", create_time: "1000600", sender: { id: "ou_x" }, root_id: "m1", ...text("@_user_1 can you check?"), mentions: [{ key: "@_user_1", id: { open_id: "ou_anna" }, name: "Anna" }] }],
            oc_dm: [{ message_id: "m3", create_time: "1000700", sender: { id: "ou_x" }, ...text("@_user_1 told me to ask you"), mentions: [{ key: "@_user_1", id: { open_id: "ou_anna" }, name: "Anna" }] }],
        };
        const fetchImpl = fakeFetch((url) => {
            if (url.includes("/im/v1/chats?")) return { code: 0, data: { items: [{ chat_id: "oc_g" }, { chat_id: "oc_dm" }] } };
            if (url.includes("/im/v1/chats/oc_g")) return { code: 0, data: { chat_mode: "group" } };
            if (url.includes("/im/v1/chats/oc_dm")) return { code: 0, data: { chat_mode: "p2p" } };
            const chat = new URL(url).searchParams.get("container_id")!;
            return { code: 0, data: { items: byChat[chat] } };
        });
        const got: string[] = [];
        const watch = new LarkWorkspace("tk", { read: { oc_g: 1_000_000, oc_dm: 1_000_000 }, threads: { m1: ["ou_steve"] } }, { api: new LarkApi(fetchImpl), deliver: (_, item) => got.push(item.text), log: () => undefined, now: () => 1_000_000 });
        await watch.tick([account("ou_steve", "s", { provider: "lark", domain: "https://open.larksuite.com", workspace: "tk" })]);
        expect(got).toEqual(["@Anna told me to ask you"]);
    });
});

describe("another agent's direct chat on Lark", () => {
    it("reaches the agent without a mention", async () => {
        const fetchImpl = fakeFetch((url) => {
            if (url.includes("/im/v1/chats?")) return { code: 0, data: { items: [{ chat_id: "oc_dm" }] } };
            if (url.includes("/im/v1/chats/oc_dm")) return { code: 0, data: { chat_mode: "p2p" } };
            if (url.includes("/im/v1/messages")) return { code: 0, data: { items: [{ message_id: "m1", create_time: "1000500", sender: { id: "ou_lisa" }, msg_type: "text", body: { content: JSON.stringify({ text: "Steve, the owner's Slack id is U1" }) } }] } };
            return { code: 99, msg: "unknown" };
        });
        const got: [string, string][] = [];
        const watch = new LarkWorkspace("tk", { read: { oc_dm: 1_000_000 }, threads: {} }, { api: new LarkApi(fetchImpl), deliver: (to, item) => got.push([to.user, item.text]), log: () => undefined, now: () => 1_000_000 });
        const lark = { provider: "lark" as const, domain: "https://open.larksuite.com", workspace: "tk" };
        await watch.tick([account("ou_steve", "s", lark), account("ou_lisa", "l", lark)]);
        expect(got).toEqual([["ou_steve", "Steve, the owner's Slack id is U1"]]);
    });
});

describe("a Lark workspace's chats", () => {
    it("include the agent's direct chats, their mode taken from the list", async () => {
        const calls: { url: string; token: string }[] = [];
        const fetchImpl = fakeFetch((url) => {
            if (url.includes("/im/v1/chats?")) return { code: 0, data: { items: [{ chat_id: "oc_dm", chat_mode: "p2p" }, { chat_id: "oc_g", chat_mode: "group" }] } };
            if (url.includes("/im/v1/messages")) {
                const chat = new URL(url).searchParams.get("container_id");
                return { code: 0, data: { items: chat === "oc_dm" ? [{ message_id: "m1", create_time: "1000500", sender: { id: "ou_owner" }, msg_type: "text", body: { content: JSON.stringify({ text: "Steve, are you there?" }) } }] : [] } };
            }
            return { code: 99, msg: "unknown" };
        }, calls);
        const got: string[] = [];
        const watch = new LarkWorkspace("tk", { read: { oc_dm: 1_000_000, oc_g: 1_000_000 }, threads: {} }, { api: new LarkApi(fetchImpl), deliver: (_, item) => got.push(item.text), log: () => undefined, now: () => 1_000_000 });
        await watch.tick([account("ou_steve", "s", { provider: "lark", domain: "https://open.larksuite.com", workspace: "tk" })]);
        const list = calls.find((call) => call.url.includes("/im/v1/chats?"))!;
        expect(new URL(list.url).searchParams.get("types")).toBe("p2p,group");
        //-- no lookup per chat: the list says which are direct
        expect(calls.some((call) => /\/im\/v1\/chats\/oc_/.test(call.url))).toBe(false);
        expect(got).toEqual(["Steve, are you there?"]);
    });
});

describe("the machine's chat watch", () => {
    let root: string;
    beforeEach(() => (root = mkdtempSync(path.join(os.tmpdir(), "fleet-watch-"))));
    afterEach(() => rmSync(root, { recursive: true, force: true }));

    it("never puts two companies, or two connectors, in one watch", () => {
        const a = account("U1", "a", { tenant: "tenant-a" });
        expect(groupKey(a)).not.toBe(groupKey({ ...a, tenant: "tenant-b" }));
        expect(groupKey(a)).not.toBe(groupKey({ ...a, connector: "c2" }));
        expect(groupKey(a)).toBe(groupKey(account("U2", "b", { tenant: "tenant-a" })));
    });

    it("reads a conversation with a token of the same company only", async () => {
        const calls: { url: string; token: string; body?: URLSearchParams }[] = [];
        const fetchImpl = fakeFetch((url) => (url.endsWith("users.conversations") ? { ok: true, channels: [{ id: "C1" }] } : { ok: true, messages: [] }), calls);
        //-- two companies' agents on this machine, both in a channel C1 of the same Slack workspace
        const steveA = account("UA", "token-a", { tenant: "tenant-a" });
        const peterB = account("UB", "token-b", { tenant: "tenant-b" });
        const watch = new ChatWatch({ root, log: silent, fetch: fetchImpl, accounts: () => [steveA, peterB] });
        await watch.tick();
        await watch.stop();
        //-- one read per company, each with its own agent's token
        const reads = calls.filter((call) => call.url.endsWith("conversations.history")).map((call) => call.token);
        expect(reads.sort()).toEqual(["token-a", "token-b"]);
    });

    it("one process at a time watches the machine", async () => {
        const first = new ChatWatch({ root, log: silent, fetch: fakeFetch(() => ({ ok: true })), accounts: () => [] });
        const second = new ChatWatch({ root, log: silent, fetch: fakeFetch(() => ({ ok: true })), accounts: () => [] });
        await first.tick();
        await second.tick();
        expect((first as unknown as { leading: boolean }).leading).toBe(true);
        expect((second as unknown as { leading: boolean }).leading).toBe(false);
        await first.stop();
        await second.tick();
        expect((second as unknown as { leading: boolean }).leading).toBe(true);
        await second.stop();
    });
});

describe("the key socket's chat routes", () => {
    let dir: string;
    beforeEach(() => (dir = mkdtempSync(path.join(os.tmpdir(), "fleet-chat-socket-"))));
    afterEach(() => rmSync(dir, { recursive: true, force: true }));

    it("the agent registers its accounts and takes its own messages only", async () => {
        const { KeySocket } = await import("../src/key-socket");
        const http = await import("node:http");
        const store = new ChatStore(path.join(dir, "chat"), "t");
        const socket = new KeySocket(path.join(dir, "keys.sock"), {
            agentId: "a1",
            computerId: "c1",
            tenantKey: { fingerprint: "t", encryptionPublicKey: "", signingPublicKey: "" },
            store: { read: () => undefined } as never,
            session: async () => ({ token: "", expiresAt: 0 }),
            chat: store,
            log: silent,
        });
        await socket.start();
        const ask = (method: string, url: string, body?: unknown) =>
            new Promise<{ status: number; value: Record<string, unknown> }>((resolve, reject) => {
                const req = http.request({ socketPath: path.join(dir, "keys.sock"), path: url, method }, (res) => {
                    let text = "";
                    res.on("data", (chunk) => (text += chunk));
                    res.on("end", () => resolve({ status: res.statusCode || 0, value: JSON.parse(text) as Record<string, unknown> }));
                });
                req.on("error", reject);
                req.end(body === undefined ? undefined : JSON.stringify(body));
            });
        try {
            expect((await ask("POST", "/chat/accounts", { accounts: [{ provider: "slack", connector: "c1", workspace: "T1", user: "U1", token: "xoxp-1" }] })).status).toBe(200);
            expect(store.accounts().map((each) => each.agentId)).toEqual(["a1"]);
            const item = { id: "m1", provider: "slack" as const, connector: "c1", at: 1, account: "U1", mentions: [], text: "hi", place: {} };
            store.put("a1", item);
            store.put("a2", { ...item, id: "other" });
            expect((await ask("GET", "/chat/messages")).value.items).toEqual([item]);
            expect((await ask("POST", "/chat/failed", { id: "m1" })).value.tries).toBe(1);
            await ask("POST", "/chat/done", { id: "m1" });
            expect(store.items("a1")).toEqual([]);
            expect(store.items("a2")).toHaveLength(1);
        } finally {
            await socket.stop();
        }
    });
});
