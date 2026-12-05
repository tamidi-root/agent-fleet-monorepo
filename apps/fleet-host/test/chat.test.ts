import { mkdtempSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { Readable } from "node:stream";

import type { FetchMessageObject, MessageStructureObject } from "imapflow";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import type { Channel } from "../src/chat/channels";
import { emailChannel, type MailConnect } from "../src/chat/email";
import { type ChatAccount, type ChatItem, ChatStore } from "../src/chat/store";
import { ChatWatch, groupKey } from "../src/chat/watch";
import type { Logger } from "../src/log";

const silent: Logger = { info: () => undefined, warn: () => undefined, error: () => undefined };

describe("the chat store", () => {
    let dir: string;
    beforeEach(() => (dir = mkdtempSync(path.join(os.tmpdir(), "fleet-chat-"))));
    afterEach(() => rmSync(dir, { recursive: true, force: true }));

    it("keeps accounts with the computer's company, and messages once, oldest first, until done or given up", () => {
        const store = new ChatStore(dir, "tenant-a");
        store.register("agent1", [{ provider: "email", connector: "c1", workspace: "x.io", user: "a@x.io", token: "p", domain: "imap.x.io" }]);
        expect(store.accounts().map((account) => [account.tenant, account.connector, account.user])).toEqual([["tenant-a", "c1", "a@x.io"]]);
        expect(() => store.register("agent1", [{ provider: "email", workspace: "x.io", user: "a@x.io", token: "x" }])).toThrow();

        const item = (id: string, at: number): ChatItem => ({ id, provider: "email", connector: "c1", at, account: "someone@x.io", mentions: [], text: id, place: {} });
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

    it("takes email accounts only: Slack and Lark are each agent's own app now", () => {
        const store = new ChatStore(dir, "t");
        expect(() => store.register("agent1", [{ provider: "slack", connector: "c1", workspace: "T1", user: "U1", token: "xoxp-1" }])).toThrow();
        expect(() => store.register("agent1", [{ provider: "lark", connector: "c1", workspace: "tk", user: "ou_1", token: "u-1" }])).toThrow();
    });

    it("an account not registered again for half an hour is left out", () => {
        const store = new ChatStore(dir, "t");
        store.register("agent1", [{ provider: "email", connector: "c1", workspace: "x.io", user: "a@x.io", token: "p", domain: "imap.x.io" }]);
        expect(store.accounts(Date.now() + 31 * 60_000)).toEqual([]);
    });
});

const account = (user: string, token: string, extra: Partial<ChatAccount> = {}): ChatAccount =>
    ({ provider: "email", connector: "c1", tenant: "t", workspace: "x.io", user, token, agentId: `agent-${user}`, updatedAt: 0, store: undefined as unknown as ChatStore, ...extra }) as ChatAccount;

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

    it("opens one watch per company, even on the same workspace", async () => {
        const polled: string[][] = [];
        const fake: Channel<Record<string, never>> = {
            fresh: () => ({}),
            open: () => ({
                provider: "email",
                async poll(accounts) {
                    polled.push(accounts.map((each) => each.token));
                },
            }),
        };
        //-- two companies' agents on this machine, on the same mail domain
        const steveA = account("steve@x.io", "token-a", { tenant: "tenant-a" });
        const peterB = account("peter@x.io", "token-b", { tenant: "tenant-b" });
        const watch = new ChatWatch({ root, log: silent, accounts: () => [steveA, peterB], channels: { email: fake } });
        await watch.tick();
        await watch.stop();
        expect(polled.sort()).toEqual([["token-a"], ["token-b"]]);
    });

    it("one process at a time watches the machine", async () => {
        const first = new ChatWatch({ root, log: silent, accounts: () => [] });
        const second = new ChatWatch({ root, log: silent, accounts: () => [] });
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
            expect((await ask("POST", "/chat/accounts", { accounts: [{ provider: "email", connector: "c1", workspace: "x.io", user: "a@x.io", token: "p", domain: "imap.x.io" }] })).status).toBe(200);
            expect(store.accounts().map((each) => each.agentId)).toEqual(["a1"]);
            const item = { id: "m1", provider: "email" as const, connector: "c1", at: 1, account: "someone@x.io", mentions: [], text: "hi", place: {} };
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

describe("the channel registry", () => {
    let root: string;
    beforeEach(() => (root = mkdtempSync(path.join(os.tmpdir(), "fleet-channels-"))));
    afterEach(() => rmSync(root, { recursive: true, force: true }));

    it("hands a channel's items to the right agent's store, and keeps its state between ticks and processes", async () => {
        const seen: { users: string[]; state: { n: number } }[] = [];
        let opened = 0;
        const fake: Channel<{ n: number }> = {
            fresh: () => ({ n: 0 }),
            open: () => {
                opened++;
                return {
                    provider: "email",
                    async poll(accounts, state, deliver) {
                        state.n++;
                        seen.push({ users: accounts.map((each) => each.user), state: { ...state } });
                        const to = accounts.find((each) => each.user === "b@x.io")!;
                        deliver(to, { id: `fake:${state.n}`, provider: "email", connector: to.connector, at: state.n, account: "someone@x.io", mentions: [], text: `#${state.n}`, place: {} });
                    },
                };
            },
        };
        const store = new ChatStore(path.join(root, "chat"), "t");
        const accounts = [account("a@x.io", "p", { provider: "email", workspace: "x.io", agentId: "agent-a", store }), account("b@x.io", "p", { provider: "email", workspace: "x.io", agentId: "agent-b", store })];
        const first = new ChatWatch({ root, log: silent, accounts: () => accounts, channels: { email: fake } });
        await first.tick();
        await first.tick();
        await first.stop();
        const second = new ChatWatch({ root, log: silent, accounts: () => accounts, channels: { email: fake } });
        await second.tick();
        await second.stop();
        expect(seen.map((each) => each.state.n)).toEqual([1, 2, 3]);
        expect(seen[0].users).toEqual(["a@x.io", "b@x.io"]);
        expect(opened).toBe(2);
        expect(store.items("agent-b").map((each) => each.text)).toEqual(["#1", "#2", "#3"]);
        expect(store.items("agent-a")).toEqual([]);
    });
});

//-- a fake IMAP server's INBOX, and the clients that log in to it
interface FakeMail {
    uid: number;
    from: string;
    to?: string[];
    cc?: string[];
    subject?: string;
    headers?: string;
    text?: string;
    html?: string;
    files?: string[];
    date?: Date;
}

class FakeInbox {
    mails: FakeMail[] = [];
    validity = 7n;
    logins: { host: string; port: number; user: string; pass: string }[] = [];
    ranges: string[] = [];

    constructor(readonly uidNext = 10) {}

    add(mail: Omit<FakeMail, "uid">) {
        const uid = Math.max(this.uidNext - 1, ...this.mails.map((each) => each.uid)) + 1;
        this.mails.push({ uid, ...mail });
        return uid;
    }

    message(mail: FakeMail): FetchMessageObject {
        const leaves: MessageStructureObject[] = [];
        if (mail.text !== undefined) leaves.push({ part: "1", type: "text/plain", parameters: { charset: "utf-8" } });
        if (mail.html !== undefined) leaves.push({ part: String(leaves.length + 1), type: "text/html" });
        for (const name of mail.files || []) leaves.push({ part: String(leaves.length + 1), type: "application/pdf", disposition: "attachment", dispositionParameters: { filename: name } });
        return {
            seq: mail.uid,
            uid: mail.uid,
            internalDate: new Date(1_000),
            envelope: {
                date: mail.date,
                subject: mail.subject,
                messageId: `<m${mail.uid}@x.io>`,
                from: [{ name: "Someone", address: mail.from }],
                to: (mail.to || []).map((address) => ({ address })),
                cc: (mail.cc || []).map((address) => ({ address })),
            },
            headers: Buffer.from(mail.headers || ""),
            bodyStructure: { type: "multipart/mixed", childNodes: leaves },
        };
    }

    connect: MailConnect = (login) => {
        this.logins.push(login);
        let usable = false;
        const inbox = this;
        return {
            get usable() {
                return usable;
            },
            async connect() {
                usable = true;
            },
            async logout() {
                usable = false;
            },
            close() {
                usable = false;
            },
            async getMailboxLock() {
                return { release: () => undefined };
            },
            async status() {
                return { uidNext: Math.max(inbox.uidNext, ...inbox.mails.map((each) => each.uid + 1)), uidValidity: inbox.validity };
            },
            async fetchAll(range) {
                inbox.ranges.push(range);
                const from = Number(range.split(":")[0]);
                const found = inbox.mails.filter((mail) => mail.uid >= from);
                //-- as IMAP does: "n:*" past the end answers the last message
                return (found.length ? found : inbox.mails.slice(-1)).map((mail) => inbox.message(mail));
            },
            async download(uid, part) {
                const mail = inbox.mails.find((each) => String(each.uid) === uid)!;
                const node = inbox.message(mail).bodyStructure!.childNodes!.find((each) => each.part === part)!;
                return { content: Readable.from([Buffer.from(node.type === "text/html" ? mail.html! : mail.text!)]) };
            },
        };
    };
}

describe("an agent's mailbox", () => {
    let root: string;
    beforeEach(() => (root = mkdtempSync(path.join(os.tmpdir(), "fleet-email-"))));
    afterEach(() => rmSync(root, { recursive: true, force: true }));

    const mailbox = (user: string, agentId: string, store: ChatStore, extra: Partial<ChatAccount> = {}) =>
        account(user, "secret", { provider: "email", workspace: user.split("@")[1], domain: "imap.x.io", agentId, store, ...extra });
    const watchOf = (inbox: FakeInbox, accounts: () => ChatAccount[]) => new ChatWatch({ root, log: silent, accounts, channels: { email: emailChannel(inbox.connect) } });

    it("queues a new mail to the agent once, from where the mailbox was when first seen", async () => {
        const inbox = new FakeInbox();
        inbox.add({ from: "old@x.io", to: ["steve@x.io"], text: "old news" });
        const store = new ChatStore(path.join(root, "chat"), "t");
        const watch = watchOf(inbox, () => [mailbox("Steve@x.io", "agent-steve", store)]);
        await watch.tick();
        expect(store.items("agent-steve")).toEqual([]);
        const uid = inbox.add({
            from: "Boss@X.io",
            to: ["Steve@x.io"],
            subject: "Re: the plan",
            headers: "In-Reply-To: <m1@x.io>\r\nReferences: <m0@x.io>\r\n <m1@x.io>\r\nAuto-Submitted: no\r\n",
            text: `  please look  ${"x".repeat(30_000)}`,
            html: "<p>ignored</p>",
            files: ["plan.pdf"],
            date: new Date(5_000),
        });
        await watch.tick();
        await watch.tick();
        await watch.stop();
        const items = store.items("agent-steve");
        expect(items).toHaveLength(1);
        expect(items[0]).toMatchObject({
            provider: "email",
            connector: "c1",
            at: 5_000,
            account: "steve@x.io",
            mentions: [],
            files: ["plan.pdf"],
            place: { uid: String(uid), folder: "INBOX", messageId: `<m${uid}@x.io>`, inReplyTo: "<m1@x.io>", references: "<m0@x.io> <m1@x.io>", subject: "Re: the plan", from: "boss@x.io", to: "steve@x.io", cc: "" },
        });
        expect(items[0].text.startsWith("please look")).toBe(true);
        expect(items[0].text).toHaveLength(20_000);
        expect(inbox.logins).toEqual([{ host: "imap.x.io", port: 993, user: "Steve@x.io", pass: "secret" }]);
    });

    it("an HTML-only mail is queued as text, with the Date header's time or else the arrival time", async () => {
        const inbox = new FakeInbox();
        const store = new ChatStore(path.join(root, "chat"), "t");
        const watch = watchOf(inbox, () => [mailbox("steve@x.io", "agent-steve", store, { domain: "mail.x.io:1993" })]);
        await watch.tick();
        inbox.add({ from: "boss@x.io", cc: ["steve@x.io"], html: "<style>p{}</style><p>Hi &amp; welcome</p><p>Line&nbsp;two<br>three</p>" });
        await watch.tick();
        await watch.stop();
        expect(store.items("agent-steve").map((each) => [each.text, each.at, each.place.subject])).toEqual([["Hi & welcome\nLine two\nthree", 1_000, ""]]);
        expect(inbox.logins[0].port).toBe(1993);
    });

    it("a restart resumes from the stored UID", async () => {
        const inbox = new FakeInbox();
        const store = new ChatStore(path.join(root, "chat"), "t");
        const accounts = () => [mailbox("steve@x.io", "agent-steve", store)];
        const first = watchOf(inbox, accounts);
        await first.tick();
        inbox.add({ from: "boss@x.io", to: ["steve@x.io"], text: "one" });
        await first.tick();
        await first.stop();
        store.done("agent-steve", store.items("agent-steve")[0].id);
        const two = inbox.add({ from: "boss@x.io", to: ["steve@x.io"], text: "two" });
        const second = watchOf(inbox, accounts);
        await second.tick();
        await second.stop();
        expect(store.items("agent-steve").map((each) => each.text)).toEqual(["two"]);
        expect(inbox.ranges.at(-1)).toBe(`${two}:*`);
    });

    it("leaves list mail, auto-replies, bounces, its own mail and mail only to someone else", async () => {
        const inbox = new FakeInbox();
        const store = new ChatStore(path.join(root, "chat"), "t");
        const watch = watchOf(inbox, () => [mailbox("steve@x.io", "agent-steve", store)]);
        await watch.tick();
        inbox.add({ from: "list@x.io", to: ["steve@x.io"], headers: "List-Id: <team.x.io>\r\n", text: "list" });
        inbox.add({ from: "news@x.io", to: ["steve@x.io"], headers: "Precedence: bulk\r\n", text: "bulk" });
        inbox.add({ from: "boss@x.io", to: ["steve@x.io"], headers: "Auto-Submitted: auto-replied\r\n", text: "away" });
        inbox.add({ from: "MAILER-DAEMON@x.io", to: ["steve@x.io"], text: "bounce" });
        inbox.add({ from: "no-reply@x.io", to: ["steve@x.io"], text: "noreply" });
        inbox.add({ from: "steve@x.io", to: ["steve@x.io"], text: "self" });
        inbox.add({ from: "boss@x.io", to: ["peter@x.io"], text: "not for steve" });
        inbox.add({ from: "boss@x.io", to: ["peter@x.io"], cc: ["steve@x.io"], text: "cc steve" });
        await watch.tick();
        await watch.stop();
        expect(store.items("agent-steve").map((each) => [each.text, each.place.to, each.place.cc])).toEqual([["cc steve", "peter@x.io", "steve@x.io"]]);
    });

    it("polls each mailbox once: two addresses separately, one address registered twice once", async () => {
        const inbox = new FakeInbox();
        const store = new ChatStore(path.join(root, "chat"), "t");
        const accounts = [mailbox("steve@x.io", "agent-steve", store), mailbox("peter@x.io", "agent-peter", store), mailbox("steve@x.io", "agent-steve2", store)];
        const watch = watchOf(inbox, () => accounts);
        await watch.tick();
        inbox.add({ from: "boss@x.io", to: ["steve@x.io", "peter@x.io"], text: "both" });
        await watch.tick();
        await watch.stop();
        expect(inbox.logins.map((each) => each.user).sort()).toEqual(["peter@x.io", "steve@x.io"]);
        expect(store.items("agent-peter").map((each) => [each.text, each.account, each.place.to])).toEqual([["both", "peter@x.io", "steve@x.io,peter@x.io"]]);
        //-- the newest registration of the address
        expect(store.items("agent-steve2").map((each) => each.text)).toEqual(["both"]);
        expect(store.items("agent-steve")).toEqual([]);
    });

    it("the store takes an email account with an IMAP host only", () => {
        const store = new ChatStore(path.join(root, "chat"), "t");
        const body = { provider: "email", connector: "c1", workspace: "x.io", user: "steve@x.io", token: "pw" };
        store.register("a1", [{ ...body, domain: "imap.x.io:993" }]);
        expect(store.accounts().map((each) => [each.provider, each.domain])).toEqual([["email", "imap.x.io:993"]]);
        expect(() => store.register("a1", [{ ...body, domain: "https://open.larksuite.com" }])).toThrow();
        expect(() => store.register("a1", [{ ...body, provider: "fax" }])).toThrow();
    });
});
