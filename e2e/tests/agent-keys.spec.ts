import { createHash, createPublicKey, verify } from "node:crypto";

import { Aes256Gcm, CipherSuite, DhkemX25519HkdfSha256, HkdfSha256 } from "@hpke/core";
import { expect, test, type Page } from "@playwright/test";
import { MongoClient, ObjectId } from "mongodb";

import { API_URL, CONSOLE_URL, E2E_DB } from "../playwright.config";
import { completeSetup, computerEncryptionKey, consoleApi, hostSession, registerFromCommand, signInConsole, signInWithNewCompany } from "../support/helpers.mjs";

//-- design/encryption-plan.md §2 and §10 end to end, with a stand-in fleet-host: the computer proves its key with the
//-- secret in its register command; at Give computer the owner's console makes the agent's key, endorses it and seals
//-- it to that computer; then the agent (its private key) can open what it should read and nothing else.
const owner = `keys-${Date.now()}@example.com`;
const DOMAIN = "hotmail.com";
const GOAL = "Rebuild the billing service in Go.";
const AI_KEY = "sk-ant-api03-e2e-agent-card-7Hq2";
const MAILBOX_PASSWORD = "e2e-mailbox-secret-81";

type Envelope = { v: number; wraps: { to: string; enc: string; key: string }[]; nonce: string; body: string; by: string; sig: string };
type HostKey = { keyId: string; status: string; endorsement?: string; encryptionPublicKey?: string; signingPublicKey?: string; sealedPrivate?: Envelope };
const b64 = (bytes: ArrayBuffer | Uint8Array) => Buffer.from(bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes)).toString("base64url");
const isPair = (value: object): value is CryptoKeyPair => "privateKey" in value && "publicKey" in value;

//-- the console's WebSocket (ClaireJS) on the browser channel, as fleet-runtime uses it; rejects when the token is refused
type BrowserMessage = { session: string; kind: string; nonce?: string; data?: string; reason?: string };
const browserSocket = (token: string) =>
    new Promise<{ send: (message: BrowserMessage) => void; next: (match?: (message: BrowserMessage) => boolean) => Promise<BrowserMessage>; close: () => void }>((resolve, reject) => {
        const ws = new WebSocket(`${API_URL.replace(/^http/, "ws")}?token=${encodeURIComponent(token)}`);
        const inbox: BrowserMessage[] = [];
        let waiting: (() => void) | undefined;
        const raw = (message: unknown) => ws.send(JSON.stringify(message));
        ws.onerror = () => reject(new Error("socket refused"));
        ws.onclose = () => reject(new Error("socket closed"));
        ws.onopen = () => raw({ type: "__READY__", data: "" });
        ws.onmessage = (event) => {
            const frame = JSON.parse(String(event.data));
            if (frame.type === "__READY__") raw({ type: "__CHANNEL_JOIN__", data: ["browser"] });
            else if (frame.type === "__CHANNEL_JOIN__") {
                if (!frame.data.includes("browser")) return reject(new Error("not on the channel"));
                resolve({
                    send: (message) => raw({ type: "__PLAIN__", data: { channel: "browser", message } }),
                    next: async (match = () => true) => {
                        const deadline = Date.now() + 15_000;
                        for (;;) {
                            const found = inbox.findIndex(match);
                            if (found >= 0) return inbox.splice(found, 1)[0];
                            if (Date.now() > deadline) throw new Error("no message");
                            await new Promise<void>((done) => ((waiting = done), setTimeout(done, 500)));
                        }
                    },
                    close: () => ws.close(),
                });
            } else if (frame.type === "__PLAIN__" && frame.data?.channel === "browser") {
                inbox.push(frame.data.message);
                waiting?.();
            }
        };
    });

//-- a key pair like an agent's: an X25519 pair (reads) and an Ed25519 pair (signs)
const agentKeys = async () => {
    const encryption = await crypto.subtle.generateKey({ name: "X25519" }, true, ["deriveBits"]);
    const signing = await crypto.subtle.generateKey({ name: "Ed25519" }, true, ["sign", "verify"]);
    if (!isPair(encryption) || !isPair(signing)) throw new Error("keys");
    const encryptionPublicKey = new Uint8Array(await crypto.subtle.exportKey("raw", encryption.publicKey));
    const signingPublicKey = new Uint8Array(await crypto.subtle.exportKey("raw", signing.publicKey));
    const keyId = b64(createHash("sha256").update(Buffer.concat([Buffer.from("agent-fleet/v1/agent-key"), encryptionPublicKey, signingPublicKey])).digest());
    return { encryption, signing, keyId, encryptionPublicKey: b64(encryptionPublicKey), signingPublicKey: b64(signingPublicKey) };
};

//-- the reader's side of an envelope: unwrap the data key with its private key, then decrypt the body
const openTextAsAgent = async (envelope: Envelope, keyId: string, keyPair: CryptoKeyPair, context: string) => {
    const wrap = envelope.wraps.find((item) => item.to === keyId);
    if (!wrap) throw new Error("not addressed to this agent");
    const suite = new CipherSuite({ kem: new DhkemX25519HkdfSha256(), kdf: new HkdfSha256(), aead: new Aes256Gcm() });
    const aad = Buffer.from(context);
    const dataKey = await suite.open({ recipientKey: keyPair, enc: Buffer.from(wrap.enc, "base64url"), info: Buffer.from("agent-fleet/v1/envelope-wrap") }, Buffer.from(wrap.key, "base64url"), aad);
    const aes = await crypto.subtle.importKey("raw", dataKey, "AES-GCM", false, ["decrypt"]);
    const plain = await crypto.subtle.decrypt({ name: "AES-GCM", iv: Buffer.from(envelope.nonce, "base64url"), additionalData: aad }, aes, Buffer.from(envelope.body, "base64url"));
    return Buffer.from(plain).toString("utf8");
};
const openAsAgent = async (envelope: Envelope, keyId: string, keyPair: CryptoKeyPair, context: string) => JSON.parse(await openTextAsAgent(envelope, keyId, keyPair, context));

//-- the writer's side, as fleet-host seals for an agent: for the readers given, signed with the agent's key
const sealAsAgent = async (plaintext: string, context: string, readers: { id: string; publicKey: CryptoKey }[], writer: { keyId: string; signing: { privateKey: CryptoKey } }): Promise<Envelope> => {
    const dataKey = crypto.getRandomValues(new Uint8Array(32));
    const nonce = crypto.getRandomValues(new Uint8Array(12));
    const aes = await crypto.subtle.importKey("raw", dataKey, "AES-GCM", false, ["encrypt"]);
    const body = b64(await crypto.subtle.encrypt({ name: "AES-GCM", iv: nonce, additionalData: Buffer.from(context) }, aes, Buffer.from(plaintext)));
    const suite = new CipherSuite({ kem: new DhkemX25519HkdfSha256(), kdf: new HkdfSha256(), aead: new Aes256Gcm() });
    const wraps = [];
    for (const reader of readers) {
        const wrap = await suite.seal({ recipientPublicKey: reader.publicKey, info: Buffer.from("agent-fleet/v1/envelope-wrap") }, dataKey, Buffer.from(context));
        wraps.push({ to: reader.id, enc: b64(wrap.enc), key: b64(wrap.ct) });
    }
    const unsigned = { v: 1, nonce: b64(nonce), body, by: writer.keyId };
    const sig = b64(await crypto.subtle.sign("Ed25519", writer.signing.privateKey, Buffer.from(JSON.stringify([1, context, unsigned.nonce, body, writer.keyId]))));
    return { ...unsigned, wraps, sig };
};

const heartbeat = async (accessToken: string) =>
    (await (await fetch(`${API_URL}/host/heartbeat`, { method: "POST", headers: { "content-type": "application/json", authorization: `Bearer ${accessToken}` }, body: JSON.stringify({ version: "0.1.0" }) })).json()) as {
        agents?: { agentId: string; key?: HostKey }[];
    };

const db = async <T,>(run: (client: MongoClient) => Promise<T>) => {
    const client = await MongoClient.connect(E2E_DB);
    try {
        return await run(client);
    } finally {
        await client.close();
    }
};

//-- key sync runs as soon as the console opens unlocked, then every 20 seconds: a reload starts it at once
const waitFor = async <T,>(page: Page, read: () => Promise<T | undefined>, timeout = 45_000) => {
    const until = Date.now() + timeout;
    for (;;) {
        const value = await read();
        if (value) return value;
        if (Date.now() > until) throw new Error("timed out");
        await page.reload();
        await page.waitForTimeout(2_000);
    }
};

test.describe.serial("agent keys", () => {
    const state: { tenantId?: string; agentId?: string; computerId?: string; keys?: { keyId: string; encryption: CryptoKeyPair; signing: { privateKey: CryptoKey } }; projectId?: string } = {};

    //-- Add computer in the console, then the stand-in fleet-host registers from the command it shows
    const addComputer = async (page: Page, name: string) => {
        await page.goto(`${CONSOLE_URL}/computers`);
        await page.getByRole("button", { name: "Add computer" }).click();
        await page.fill("#ac-name", name);
        await page.getByRole("button", { name: "Continue" }).click();
        const command = await page.locator("pre.code", { hasText: "fleet-host register --token" }).first().innerText();
        await page.getByRole("dialog").getByRole("button", { name: "Done" }).click();
        return command;
    };

    test("set up a company with an AI key and an engineer with a mailbox password", async ({ page }) => {
        await signInWithNewCompany(page, CONSOLE_URL, { email: owner, company: "Keys Co", domain: DOMAIN });
        await completeSetup(API_URL, owner, { computer: false });
        state.computerId = await registerFromCommand(API_URL, await addComputer(page, "keys-server"));

        await page.goto(`${CONSOLE_URL}/company/settings?sec=ai`);
        await page.getByRole("button", { name: "Add key" }).first().click();
        await page.fill("#kd-key", AI_KEY);
        await page.getByRole("button", { name: "Save key" }).click();
        await expect(page.getByText(/sk-ant-…7Hq2/)).toBeVisible();

        await page.goto(`${CONSOLE_URL}/team/hire`);
        await page.fill("#nm", "Kim");
        await page.getByText("Engineer", { exact: true }).first().click();
        await page.fill("#pw", MAILBOX_PASSWORD);
        await page.getByRole("button", { name: "Hire agent →" }).click();
        await expect(page).toHaveURL(/\/team\/[a-f0-9]{24}$/);
        state.agentId = page.url().split("/").pop();

        const { headers } = await consoleApi(API_URL, owner);
        state.tenantId = headers["x-tenant-id"];
        //-- neither secret is readable on the platform
        await db(async (client) => {
            const stored = JSON.stringify([await client.db().collection("aiprovider").find({ tenantId: new ObjectId(state.tenantId) }).toArray(), await client.db().collection("agent").findOne({ _id: new ObjectId(state.agentId) })]);
            expect(stored).not.toContain(AI_KEY);
            expect(stored).not.toContain(MAILBOX_PASSWORD);
            expect(stored).toContain("sk-ant-…7Hq2");
        });
    });

    test("the console pins the computer's key: proven with the secret from its command, which is then gone", async ({ page }) => {
        await signInConsole(page, CONSOLE_URL, owner);
        const pinned = await waitFor(page, () =>
            db(async (client) => {
                const computer = await client.db().collection("computer").findOne({ _id: new ObjectId(state.computerId) });
                return computer?.encryptionKeyEndorsement ? computer : undefined;
            }),
        );
        //-- the one-time secret is no longer kept, even sealed
        expect(pinned.keySecret).toBeUndefined();
        const { headers } = await consoleApi(API_URL, owner);
        const fingerprint = (await (await fetch(`${API_URL}/tenant/current`, { headers })).json()).keyFingerprint;
        const session = await hostSession(API_URL, state.computerId!);
        const message = ["agent-fleet/v1/computer-key-endorsement", fingerprint, state.computerId, pinned.encryptionPublicKey].join("\n");
        const signingKey = createPublicKey({ key: { kty: "OKP", crv: "Ed25519", x: session.tenantKey!.signingPublicKey }, format: "jwk" });
        expect(verify(null, Buffer.from(message), signingKey, Buffer.from(pinned.encryptionKeyEndorsement, "base64url"))).toBe(true);
    });

    test("a computer whose key doesn't match the secret in its command is never trusted", async ({ page }) => {
        await signInConsole(page, CONSOLE_URL, owner);
        const command = await addComputer(page, "keys-imposter");
        //-- registered with another secret: the platform's own key would look like this
        const forged = command.replace(/--secret [0-9a-f]{64}/, `--secret ${"ab".repeat(32)}`);
        const computerId = await registerFromCommand(API_URL, forged);
        await page.reload();
        await page.waitForTimeout(4_000);
        const computer = await db((client) => client.db().collection("computer").findOne({ _id: new ObjectId(computerId) }));
        expect(computer?.encryptionKeyEndorsement).toBeUndefined();
        //-- and the platform refuses a pin the company key didn't sign
        const { headers } = await consoleApi(API_URL, owner);
        expect((await fetch(`${API_URL}/computer-keys/${computerId}/pin`, { method: "POST", headers, body: JSON.stringify({ endorsement: b64(new Uint8Array(64)) }) })).status).toBe(422);
    });

    test("Give computer: the console makes Kim's key, endorsed and sealed to the computer; fleet-host opens it", async ({ page }) => {
        const { headers } = await consoleApi(API_URL, owner);
        const given = await fetch(`${API_URL}/agent/${state.agentId}/computer`, { method: "PUT", headers, body: JSON.stringify({ computerId: state.computerId }) });
        expect(given.ok).toBeTruthy();

        //-- fleet-host: the platform's company key is the one in the register command, and the computer runs Kim
        const session = await hostSession(API_URL, state.computerId!);
        const fingerprint = (await (await fetch(`${API_URL}/tenant/current`, { headers })).json()).keyFingerprint;
        expect(session.tenantKey?.fingerprint).toBe(fingerprint);
        expect((await heartbeat(session.accessToken)).agents).toEqual([{ agentId: state.agentId }]);

        //-- the owner's console, open and unlocked, makes the key: no code to type
        await signInConsole(page, CONSOLE_URL, owner);
        await page.goto(`${CONSOLE_URL}/team/${state.agentId}`);
        await expect(page.getByText("Key ready", { exact: true })).toBeVisible({ timeout: 30_000 });
        const key = (await heartbeat(session.accessToken)).agents![0].key!;
        expect(key.status).toBe("ACTIVE");

        //-- what fleet-host checks: endorsed by the pinned company key, for this agent on this computer
        const message = ["agent-fleet/v1/agent-key-endorsement", fingerprint, state.agentId, state.computerId, key.keyId].join("\n");
        const signingKey = createPublicKey({ key: { kty: "OKP", crv: "Ed25519", x: session.tenantKey!.signingPublicKey }, format: "jwk" });
        expect(verify(null, Buffer.from(message), signingKey, Buffer.from(key.endorsement!, "base64url"))).toBe(true);
        expect(verify(null, Buffer.from(message.replace(state.computerId!, "000000000000000000000000")), signingKey, Buffer.from(key.endorsement!, "base64url"))).toBe(false);
        const keyId = b64(createHash("sha256").update(Buffer.concat([Buffer.from("agent-fleet/v1/agent-key"), Buffer.from(key.encryptionPublicKey!, "base64url"), Buffer.from(key.signingPublicKey!, "base64url")])).digest());
        expect(keyId).toBe(key.keyId);

        //-- the private halves are sealed to this computer's key only: fleet-host opens them, the platform can't
        expect(key.sealedPrivate!.wraps.map((wrap) => wrap.to)).toEqual([`computer-${state.computerId}`]);
        const computerPrivate = computerEncryptionKey(state.computerId);
        const computerPair = {
            privateKey: await crypto.subtle.importKey("pkcs8", computerPrivate.export({ type: "pkcs8", format: "der" }), { name: "X25519" }, false, ["deriveBits"]),
            publicKey: await crypto.subtle.importKey("raw", Buffer.from(createPublicKey(computerPrivate).export({ format: "jwk" }).x!, "base64url"), { name: "X25519" }, true, []),
        };
        const halves = await openAsAgent(key.sealedPrivate!, `computer-${state.computerId}`, computerPair, `agent-fleet/v1/agent-private-key/${fingerprint}/${state.agentId}/${state.computerId}/${key.keyId}`);
        state.keys = {
            keyId: key.keyId,
            encryption: {
                privateKey: await crypto.subtle.importKey("pkcs8", Buffer.from(halves.encryptionPrivateKey, "base64url"), { name: "X25519" }, false, ["deriveBits"]),
                publicKey: await crypto.subtle.importKey("raw", Buffer.from(key.encryptionPublicKey!, "base64url"), { name: "X25519" }, true, []),
            },
            signing: { privateKey: await crypto.subtle.importKey("pkcs8", Buffer.from(halves.signingPrivateKey, "base64url"), { name: "Ed25519" }, false, ["sign"]) },
        };
        const stored = await db((client) => client.db().collection("agentkey").findOne({ keyId: key.keyId }));
        expect(JSON.stringify(stored)).not.toContain(halves.encryptionPrivateKey);

        await page.goto(`${CONSOLE_URL}/company/settings?sec=keys`);
        await expect(page.getByTestId("key-fingerprint")).toHaveText(fingerprint);
        await expect(page.locator(".kv", { hasText: "Kim" })).toContainText("Active");
    });

    test("the agent opens its project's goal, the AI key and its mailbox password", async ({ page }) => {
        await signInConsole(page, CONSOLE_URL, owner);
        await page.goto(`${CONSOLE_URL}/projects/new`);
        await page.fill("#pn", "Billing");
        await page.fill("#pg", GOAL);
        await page.getByRole("button", { name: /Kim/ }).click();
        await page.getByRole("button", { name: "Create project" }).click();
        await expect(page).toHaveURL(/\/projects\/[a-f0-9]{24}$/);
        state.projectId = page.url().split("/").pop();

        const keyId = state.keys!.keyId;
        const wrapped = (envelope?: Envelope) => !!envelope?.wraps.some((wrap) => wrap.to === keyId);
        const stored = await waitFor(page, () =>
            db(async (client) => {
                const project = await client.db().collection("project").findOne({ _id: new ObjectId(state.projectId) });
                const provider = await client.db().collection("aiprovider").findOne({ tenantId: new ObjectId(state.tenantId), type: "ANTHROPIC" });
                const agent = await client.db().collection("agent").findOne({ _id: new ObjectId(state.agentId) });
                return wrapped(project?.goal) && wrapped(provider?.secret) && wrapped(agent?.emailSecret) ? { goal: project!.goal, aiKey: provider!.secret, mailbox: agent!.emailSecret, email: agent!.email } : undefined;
            }),
        );

        const pair = state.keys!.encryption;
        expect(await openAsAgent(stored.goal, keyId, pair, `${state.tenantId}/project/${state.projectId}/goal`)).toBe(GOAL);
        expect(await openAsAgent(stored.aiKey, keyId, pair, `${state.tenantId}/ai-provider/ANTHROPIC`)).toEqual({ key: AI_KEY });
        expect(await openAsAgent(stored.mailbox, keyId, pair, `${state.tenantId}/agent-mailbox/${stored.email}`)).toEqual({ password: MAILBOX_PASSWORD });
        //-- bound to what it is: the goal doesn't open as another project's
        await expect(openAsAgent(stored.goal, keyId, pair, `${state.tenantId}/project/000000000000000000000000/goal`)).rejects.toThrow();
    });

    test("chat: the owner's message and file reach the agent sealed; the agent's signed reply shows in the console", async ({ page }) => {
        const keys = state.keys!;
        const host = await hostSession(API_URL, state.computerId!);
        const session = await (await fetch(`${API_URL}/host/agents/${state.agentId}/session`, { method: "POST", headers: { authorization: `Bearer ${host.accessToken}` } })).json();
        const asAgent = async (path: string, body: unknown) =>
            (await fetch(`${API_URL}${path}`, { method: "POST", headers: { "content-type": "application/json", authorization: `Bearer ${session.token}` }, body: JSON.stringify(body) })).json();

        await signInConsole(page, CONSOLE_URL, owner);
        await page.goto(`${CONSOLE_URL}/team/${state.agentId}?tab=chat`);
        const input = page.getByRole("textbox", { name: "Message Kim…" });
        await expect(input).toBeEnabled();
        await page.getByTestId("chat-files").setInputFiles({ name: "plan.csv", mimeType: "text/csv", buffer: Buffer.from("task,owner\nbilling,Kim\n") });
        await expect(page.locator(".chip", { hasText: "plan.csv" })).toBeVisible();
        await input.fill("Please look at the plan");
        await page.getByRole("button", { name: "Send", exact: true }).click();
        //-- shown at once, queued (an empty circle), and the box is free for the next message
        await expect(page.getByTestId("chat-message")).toHaveCount(1);
        await expect(input).toHaveValue("");
        await expect(page.getByRole("button", { name: "Send", exact: true })).toBeEnabled();
        //-- once sent: the circle goes, and the message isn't shown twice
        await expect(page.locator('[data-testid="chat-message"][data-queued]')).toHaveCount(0);
        await expect(page.getByTestId("chat-message")).toHaveCount(1);

        //-- the agent: its inbox, then the envelope opened with its own key, then the file decrypted with the key inside
        const [item] = (await asAgent("/agent-runtime/inbox/receive", { waitSeconds: 5 })).items;
        const message = item.message;
        expect(message.threadKey).toBe(`console:${state.agentId}`);
        const content = await openAsAgent(message.envelope, keys.keyId, keys.encryption, `${state.tenantId}/relay/${message.threadKey}/${message.dedupeKey}`);
        expect(content.text).toBe("Please look at the plan");
        const [file] = content.files;
        expect(file).toMatchObject({ name: "plan.csv", type: "text/csv" });
        const signed = await asAgent("/agent-runtime/memory/download-url", { key: file.objectKey });
        const cipher = await (await fetch(signed.url)).arrayBuffer();
        expect(Buffer.from(cipher).toString()).not.toContain("billing");
        const aes = await crypto.subtle.importKey("raw", Buffer.from(file.key, "base64url"), "AES-GCM", false, ["decrypt"]);
        expect(Buffer.from(await crypto.subtle.decrypt({ name: "AES-GCM", iv: Buffer.from(file.nonce, "base64url") }, aes, cipher)).toString()).toBe("task,owner\nbilling,Kim\n");
        await asAgent("/agent-runtime/inbox/ack", { leaseToken: item.leaseToken });

        //-- the agent replies, sealed for the company key and signed with its own key
        const dedupeKey = "reply-1";
        const context = `${state.tenantId}/relay/${message.threadKey}/${dedupeKey}`;
        const tenantPublic = await crypto.subtle.importKey("raw", Buffer.from(host.tenantKey!.encryptionPublicKey, "base64url"), { name: "X25519" }, true, []);
        const dataKey = crypto.getRandomValues(new Uint8Array(32));
        const nonce = crypto.getRandomValues(new Uint8Array(12));
        const aesReply = await crypto.subtle.importKey("raw", dataKey, "AES-GCM", false, ["encrypt"]);
        const body = b64(await crypto.subtle.encrypt({ name: "AES-GCM", iv: nonce, additionalData: Buffer.from(context) }, aesReply, Buffer.from(JSON.stringify({ text: "Looks **good**: billing is mine." }))));
        const suite = new CipherSuite({ kem: new DhkemX25519HkdfSha256(), kdf: new HkdfSha256(), aead: new Aes256Gcm() });
        const wrap = await suite.seal({ recipientPublicKey: tenantPublic, info: Buffer.from("agent-fleet/v1/envelope-wrap") }, dataKey, Buffer.from(context));
        const unsigned = { v: 1, nonce: b64(nonce), body, by: keys.keyId };
        const sig = b64(await crypto.subtle.sign("Ed25519", keys.signing.privateKey, Buffer.from(JSON.stringify([1, context, unsigned.nonce, body, keys.keyId]))));
        const envelope = { ...unsigned, wraps: [{ to: host.tenantKey!.fingerprint, enc: b64(wrap.enc), key: b64(wrap.ct) }], sig };
        expect(await asAgent("/agent-runtime/relay/send", { threadKey: message.threadKey, toAgentIds: [], toOwner: true, dedupeKey, envelope })).toHaveProperty("id");

        const reply = page.locator('[data-testid="chat-message"][data-mine="false"]');
        await expect(reply).toContainText("Looks good: billing is mine.");
        await expect(reply.locator("strong")).toHaveText("good");
    });

    test("chat pages: the newest 20 first, older ones as the log is scrolled up, none missed", async ({ page }) => {
        const host = await hostSession(API_URL, state.computerId!);
        const session = await (await fetch(`${API_URL}/host/agents/${state.agentId}/session`, { method: "POST", headers: { authorization: `Bearer ${host.accessToken}` } })).json();
        const thread = `console:${state.agentId}`;
        //-- the two messages of the chat test, then 45 replies (unsigned: shown as unreadable, which is enough to count)
        for (let at = 1; at <= 45; at++) {
            const envelope = { v: 1, wraps: [{ to: "tenant", enc: "e", key: "k" }], nonce: "n", body: Buffer.from(`page ${at}`).toString("base64url"), by: "x", sig: "s" };
            const sent = await fetch(`${API_URL}/agent-runtime/relay/send`, {
                method: "POST",
                headers: { "content-type": "application/json", authorization: `Bearer ${session.token}` },
                body: JSON.stringify({ threadKey: thread, toAgentIds: [], toOwner: true, dedupeKey: `page-${at}`, envelope }),
            });
            expect(sent.ok).toBeTruthy();
        }

        //-- the API: pages of 20 from the newest, oldest first within a page; walking back reaches every message once
        const { headers } = await consoleApi(API_URL, owner);
        type Page = { messages: { id: string; createdAt: number }[]; hasMore: boolean };
        const history = async (before?: number): Promise<Page> => (await fetch(`${API_URL}/agent/${state.agentId}/chat${before ? `?before=${before}` : ""}`, { headers })).json();
        const newest = await history();
        expect(newest.messages).toHaveLength(20);
        expect(newest.hasMore).toBe(true);
        const seen = new Set<string>();
        let current = newest;
        for (let pages = 0; pages < 10; pages++) {
            current.messages.forEach((message) => seen.add(message.id));
            if (!current.hasMore) break;
            current = await history(current.messages[0].createdAt);
        }
        expect(current.hasMore).toBe(false);
        expect(seen.size).toBe(47);

        //-- the console: the newest page, then older pages as the log is scrolled to the top, until all are shown
        await signInConsole(page, CONSOLE_URL, owner);
        await page.goto(`${CONSOLE_URL}/team/${state.agentId}?tab=chat`);
        const messages = page.getByTestId("chat-message");
        await expect(messages.first()).toBeVisible();
        const first = await messages.count();
        expect(first).toBeGreaterThanOrEqual(20);
        expect(first).toBeLessThan(47);
        const log = page.getByRole("log");
        //-- as a person does: the wheel over the log, upwards, until every page is in
        await log.hover();
        await expect(async () => {
            await page.mouse.wheel(0, -3000);
            expect(await messages.count()).toBe(47);
        }).toPass({ timeout: 20_000 });
        //-- the oldest message is the owner's first one
        await expect(messages.first()).toHaveAttribute("data-mine", "true");
    });

    test("remote control: the agent hands its browser over; the owner takes over from the chat, sees the page and clicks in it", async ({ page }) => {
        test.setTimeout(120_000);
        const keys = state.keys!;
        const host = await hostSession(API_URL, state.computerId!);
        const agentSession = async () => (await (await fetch(`${API_URL}/host/agents/${state.agentId}/session`, { method: "POST", headers: { authorization: `Bearer ${host.accessToken}` } })).json()).token as string;
        const token = await agentSession();
        const asAgent = async (path: string, body: unknown = {}) =>
            (await fetch(`${API_URL}${path}`, { method: "POST", headers: { "content-type": "application/json", authorization: `Bearer ${token}` }, body: JSON.stringify(body) })).json();

        //-- the session, and the agent on the browser channel (as fleet-runtime does it)
        const opened = await asAgent("/agent-runtime/browser-sessions");
        expect(opened).toMatchObject({ id: expect.any(String), status: "OPEN" });
        const agentSocket = await browserSocket(token);
        agentSocket.send({ session: opened.id, kind: "join" });
        expect(await agentSocket.next()).toEqual({ session: opened.id, kind: "joined" });

        //-- the agent's message: what to do, and the session with its key (sealed: the platform never sees the key)
        const sessionKey = crypto.getRandomValues(new Uint8Array(32));
        const dedupeKey = "handover-1";
        const thread = `console:${state.agentId}`;
        const context = `${state.tenantId}/relay/${thread}/${dedupeKey}`;
        const tenantPublic = await crypto.subtle.importKey("raw", Buffer.from(host.tenantKey!.encryptionPublicKey, "base64url"), { name: "X25519" }, true, []);
        const dataKey = crypto.getRandomValues(new Uint8Array(32));
        const nonce = crypto.getRandomValues(new Uint8Array(12));
        const content = { text: "Please tick the captcha, then press Done", kind: "help", browserSession: { id: opened.id, key: b64(sessionKey), expiresAt: opened.expiresAt } };
        const body = b64(await crypto.subtle.encrypt({ name: "AES-GCM", iv: nonce, additionalData: Buffer.from(context) }, await crypto.subtle.importKey("raw", dataKey, "AES-GCM", false, ["encrypt"]), Buffer.from(JSON.stringify(content))));
        const suite = new CipherSuite({ kem: new DhkemX25519HkdfSha256(), kdf: new HkdfSha256(), aead: new Aes256Gcm() });
        const wrap = await suite.seal({ recipientPublicKey: tenantPublic, info: Buffer.from("agent-fleet/v1/envelope-wrap") }, dataKey, Buffer.from(context));
        const unsigned = { v: 1, nonce: b64(nonce), body, by: keys.keyId };
        const sig = b64(await crypto.subtle.sign("Ed25519", keys.signing.privateKey, Buffer.from(JSON.stringify([1, context, unsigned.nonce, body, keys.keyId]))));
        expect(await asAgent("/agent-runtime/relay/send", { threadKey: thread, toAgentIds: [], toOwner: true, dedupeKey, envelope: { ...unsigned, wraps: [{ to: host.tenantKey!.fingerprint, enc: b64(wrap.enc), key: b64(wrap.ct) }], sig } })).toHaveProperty("id");

        //-- a forged token isn't let on the socket; a socket that didn't join the session can't speak on it
        expect(await browserSocket(`${token.slice(0, -4)}AAAA`).catch(() => undefined)).toBeUndefined();
        const stranger = await browserSocket(token);
        stranger.send({ session: opened.id, kind: "frame", nonce: "n", data: "d" });
        expect(await stranger.next()).toEqual({ session: opened.id, kind: "end", reason: "not-joined" });
        stranger.close();

        await signInConsole(page, CONSOLE_URL, owner);
        await page.goto(`${CONSOLE_URL}/team/${state.agentId}?tab=chat`);
        await page.getByTestId("browser-open").click();
        const viewer = page.getByTestId("browser-viewer");
        await expect(viewer).toBeVisible();
        //-- the owner is on: the agent hears it, and streams the page (sealed with the session key, as the agent and the owner)
        expect(await agentSocket.next()).toEqual({ session: opened.id, kind: "peer" });
        const aes = await crypto.subtle.importKey("raw", sessionKey, "AES-GCM", false, ["encrypt", "decrypt"]);
        const frameNonce = crypto.getRandomValues(new Uint8Array(12));
        const jpeg = await page.screenshot({ type: "jpeg", quality: 30 });
        const frame = { jpeg: jpeg.toString("base64"), width: 1920, height: 1080, url: "https://example.com/sign-up" };
        const frameData = await crypto.subtle.encrypt({ name: "AES-GCM", iv: frameNonce, additionalData: Buffer.from(`${opened.id}|agent`) }, aes, Buffer.from(JSON.stringify(frame)));
        agentSocket.send({ session: opened.id, kind: "frame", nonce: b64(frameNonce), data: b64(frameData) });
        await expect(viewer).toContainText("https://example.com/sign-up");
        await expect(page.getByTestId("browser-status")).toContainText("Live");

        //-- the owner clicks the middle of the page: it reaches the agent, readable only with the key, as the owner's
        const shown = viewer.getByRole("img");
        await shown.click({ position: { x: (await shown.boundingBox())!.width / 2, y: (await shown.boundingBox())!.height / 2 } });
        const input = await agentSocket.next((message) => message.kind === "input");
        const events = JSON.parse(Buffer.from(await crypto.subtle.decrypt({ name: "AES-GCM", iv: new Uint8Array(Buffer.from(input.nonce!, "base64url")), additionalData: Buffer.from(`${opened.id}|owner`) }, aes, new Uint8Array(Buffer.from(input.data!, "base64url")))).toString());
        const down = events.find((event: { type: string }) => event.type === "down");
        expect(down).toMatchObject({ button: "left" });
        expect(down.x).toBeCloseTo(0.5, 1);
        expect(down.y).toBeCloseTo(0.5, 1);

        //-- Done: both sides hear the end; the session is over for the agent too
        await page.getByTestId("browser-done").click();
        await expect(viewer).toBeHidden();
        expect(await agentSocket.next((message) => message.kind === "end")).toEqual({ session: opened.id, kind: "end", reason: "owner" });
        const after = await (await fetch(`${API_URL}/agent-runtime/browser-sessions/${opened.id}`, { headers: { authorization: `Bearer ${token}` } })).json();
        expect(after).toMatchObject({ status: "ENDED", endedBy: "owner" });
        agentSocket.close();
    });

    test("company skills: written and sealed in the console, offered to every role, opened by the agents that have them", async ({ page }) => {
        const { headers } = await consoleApi(API_URL, owner);
        await signInConsole(page, CONSOLE_URL, owner);
        await page.goto(`${CONSOLE_URL}/knowledge?tab=skills`);
        await expect(page.getByRole("tab", { name: "Skills" })).toHaveAttribute("aria-selected", "true");
        await expect(page.locator(".af-nav").getByRole("link", { name: "Knowledge & Skills" })).toBeVisible();
        await page.getByRole("button", { name: "+ Add skill" }).click();
        await page.fill("#sk-n", "Code review at Keys Co");
        await page.fill("#sk-d", "How we review pull requests");
        await page.fill("#sk-i", "## Review\nTwo approvals for billing changes.");
        await page.getByRole("button", { name: "Add skill", exact: true }).click();
        const row = page.getByTestId("company-skill").filter({ hasText: "Code review at Keys Co" });
        await expect(row).toContainText("v1");

        //-- only this company sees it; it is offered for every role; its instructions aren't readable on the platform
        const [skill] = (await (await fetch(`${API_URL}/company-skills`, { headers })).json()).skills as { skillId: string }[];
        expect(skill.skillId).toMatch(/^t-code-review-at-keys-co-[0-9a-f]{6}$/);
        const catalog = await (await fetch(`${API_URL}/agent-catalog`, { headers })).json();
        expect(catalog.skills.find((item: { skillId: string }) => item.skillId === skill.skillId)).toMatchObject({ company: true });
        expect(catalog.roles.find((role: { role: string }) => role.role === "ENGINEER").available).toContain(skill.skillId);
        expect(JSON.stringify(await db((client) => client.db().collection("skillversion").find({ skillId: skill.skillId }).toArray()))).not.toContain("Two approvals");

        //-- given to Kim: the open console seals it for her key; she opens it
        const detail = await (await fetch(`${API_URL}/agent/${state.agentId}`, { headers })).json();
        const current = (detail.skills as { skillId: string }[]).map((item) => item.skillId);
        expect((await fetch(`${API_URL}/agent/${state.agentId}`, { method: "PUT", headers, body: JSON.stringify({ skills: [...current, skill.skillId] }) })).ok).toBeTruthy();
        await waitFor(page, () =>
            db(async (client) => ((await client.db().collection("skillversion").findOne({ skillId: skill.skillId, version: 1 }))?.content as Envelope | undefined)?.wraps.some((wrap) => wrap.to === state.keys!.keyId) || undefined),
        );
        const host = await hostSession(API_URL, state.computerId!);
        const token = (await (await fetch(`${API_URL}/host/agents/${state.agentId}/session`, { method: "POST", headers: { authorization: `Bearer ${host.accessToken}` } })).json()).token;
        const runtimeSkills = async () => (await (await fetch(`${API_URL}/agent-runtime/skills`, { headers: { authorization: `Bearer ${token}` } })).json()).skills as { skillId: string; version: number; content?: Envelope }[];
        const mine = (await runtimeSkills()).find((item) => item.skillId === skill.skillId)!;
        expect(mine.version).toBe(1);
        expect(await openAsAgent(mine.content!, state.keys!.keyId, state.keys!.encryption, `${state.tenantId}/skill/${skill.skillId}/1`)).toEqual({ instructions: "## Review\nTwo approvals for billing changes." });

        //-- a new version: Kim (auto-update on) moves to it
        await row.getByRole("button", { name: "Edit" }).click();
        await page.fill("#sk-i", "## Review\nTwo approvals for billing and auth changes.");
        await page.fill("#sk-c", "Auth changes need two approvals too");
        await page.getByRole("button", { name: "Publish version 2" }).click();
        await expect(row).toContainText("v2");
        expect((await runtimeSkills()).find((item) => item.skillId === skill.skillId)?.version).toBe(2);

        //-- retired: off the pickers and off Kim
        await row.getByRole("button", { name: /Retire/ }).click();
        await page.getByRole("dialog").getByRole("button", { name: "Retire" }).click();
        await expect(page.getByTestId("company-skill")).toHaveCount(0);
        expect((await runtimeSkills()).some((item) => item.skillId === skill.skillId)).toBe(false);
    });

    test("memory: the agent's sealed memory opens in the console, and moves to its next computer's key", async ({ page }) => {
        const { headers } = await consoleApi(API_URL, owner);
        const first = state.keys!;
        const host = await hostSession(API_URL, state.computerId!);
        const agentSession = async (computerId: string) => {
            const session = await hostSession(API_URL, computerId);
            return (await (await fetch(`${API_URL}/host/agents/${state.agentId}/session`, { method: "POST", headers: { authorization: `Bearer ${session.accessToken}` } })).json()).token as string;
        };
        const asAgent = (token: string) => async (method: string, path: string, body?: unknown) =>
            (await fetch(`${API_URL}${path}`, { method, headers: { "content-type": "application/json", authorization: `Bearer ${token}` }, ...(body !== undefined && { body: JSON.stringify(body) }) })).json();
        const kim = asAgent(await agentSession(state.computerId!));
        const tenant = { id: host.tenantKey!.fingerprint, publicKey: await crypto.subtle.importKey("raw", Buffer.from(host.tenantKey!.encryptionPublicKey, "base64url"), { name: "X25519" }, true, []) };
        const context = (key: string) => `${state.tenantId}/agent/${state.agentId}/memory/${key}`;

        //-- what the runtime writes: a snapshot and an op log after it, sealed for the company key and Kim, then the manifest
        const snapshot = JSON.stringify({
            format: 1, version: 1, opsAfter: 2, embedModel: "multilingual-e5-small", embedDim: 384,
            nodes: [
                { id: "person:lan", type: "person", title: "Lan", summary: "Product owner", refs: ["chat:m1"], status: "active", uses: 2 },
                { id: "service:billing-api", type: "service", title: "Billing API", summary: "Charges customers", refs: ['mcp:notion/notion-fetch {"id": "spec"}'], status: "active", uses: 5 },
            ],
            edges: [{ src: "person:lan", rel: "owns", dst: "service:billing-api", confidence: 0.9 }],
        });
        const ops = [
            JSON.stringify({ op: "upsert_node", id: "decision:use-go", type: "decision", title: "Use Go", summary: "For the billing rewrite", refs: [], status: "active", seq: 3, at: Date.now() }),
            JSON.stringify({ op: "add_edge", src: "decision:use-go", rel: "affects", dst: "service:billing-api", confidence: 0.8, seq: 4, at: Date.now() }),
        ].join("\n");
        const written: Record<string, string> = { "snapshots/v1.json": snapshot, "ops/4.jsonl": ops };
        for (const [key, plaintext] of Object.entries(written)) {
            const { url } = await kim("POST", "/agent-runtime/memory/upload-url", { key });
            const envelope = await sealAsAgent(plaintext, context(key), [tenant, { id: first.keyId, publicKey: first.encryption.publicKey }], first);
            expect((await fetch(url, { method: "PUT", body: JSON.stringify(envelope) })).ok).toBeTruthy();
        }
        const manifest = { version: 1, snapshot: "snapshots/v1.json", opsAfter: 2, nodes: 3, bytes: 4096, embedModel: "multilingual-e5-small", embedDim: 384 };
        expect((await kim("PUT", "/agent-runtime/memory/manifest", { manifest, keyId: first.keyId })).manifest).toEqual(manifest);
        expect((await kim("GET", "/agent-runtime/memory/config")).readable).toBe(true);

        //-- the owner's console opens it: the snapshot and the ops after it, as one graph
        await signInConsole(page, CONSOLE_URL, owner);
        await page.goto(`${CONSOLE_URL}/team/${state.agentId}?tab=memory`);
        await page.getByRole("button", { name: "View memory" }).click();
        const dialog = page.getByRole("dialog");
        await expect(dialog.getByRole("heading", { name: "Kim's memory" })).toBeVisible();
        await expect(dialog.getByText("3 entries · 2 relations")).toBeVisible({ timeout: 30_000 });
        await dialog.getByRole("button", { name: "Close" }).click();
        await expect(page.getByRole("dialog")).toHaveCount(0);

        //-- Kim moves to another computer: a new key, which can't open what the first one wrote
        expect((await fetch(`${API_URL}/agent/${state.agentId}/computer`, { method: "DELETE", headers })).ok).toBeTruthy();
        const second = await registerFromCommand(API_URL, await addComputer(page, "keys-server-2"));
        await waitFor(page, () => db(async (client) => (await client.db().collection("computer").findOne({ _id: new ObjectId(second) }))?.encryptionKeyEndorsement));
        expect((await fetch(`${API_URL}/agent/${state.agentId}/computer`, { method: "PUT", headers, body: JSON.stringify({ computerId: second }) })).ok).toBeTruthy();
        const kim2 = asAgent(await agentSession(second));
        const newKey = await waitFor(page, async () => (await heartbeat((await hostSession(API_URL, second)).accessToken)).agents?.[0]?.key);

        //-- the open console hands the memory over (right after it made the key): re-sealed for the new key, signed by the
        //-- company key, same names
        await waitFor(page, () => db(async (client) => (await client.db().collection("agent").findOne({ _id: new ObjectId(state.agentId) }))?.memoryKeyId === newKey.keyId || undefined), 60_000);
        expect((await kim2("GET", "/agent-runtime/memory/config")).readable).toBe(true);
        const fingerprint = host.tenantKey!.fingerprint;
        const computerPrivate = computerEncryptionKey(second);
        const computerPair = {
            privateKey: await crypto.subtle.importKey("pkcs8", computerPrivate.export({ type: "pkcs8", format: "der" }), { name: "X25519" }, false, ["deriveBits"]),
            publicKey: await crypto.subtle.importKey("raw", Buffer.from(createPublicKey(computerPrivate).export({ format: "jwk" }).x!, "base64url"), { name: "X25519" }, true, []),
        };
        const halves = await openAsAgent(newKey.sealedPrivate!, `computer-${second}`, computerPair, `agent-fleet/v1/agent-private-key/${fingerprint}/${state.agentId}/${second}/${newKey.keyId}`);
        const pair = {
            privateKey: await crypto.subtle.importKey("pkcs8", Buffer.from(halves.encryptionPrivateKey, "base64url"), { name: "X25519" }, false, ["deriveBits"]),
            publicKey: await crypto.subtle.importKey("raw", Buffer.from(newKey.encryptionPublicKey!, "base64url"), { name: "X25519" }, true, []),
        };
        for (const [key, plaintext] of Object.entries(written)) {
            const { url } = await kim2("POST", "/agent-runtime/memory/download-url", { key });
            const envelope = (await (await fetch(url)).json()) as Envelope;
            expect(envelope.by).toBe(fingerprint);
            expect(await openTextAsAgent(envelope, newKey.keyId, pair, context(key))).toBe(plaintext);
        }
        state.computerId = second;
        state.keys = { keyId: newKey.keyId, encryption: pair, signing: { privateKey: await crypto.subtle.importKey("pkcs8", Buffer.from(halves.signingPrivateKey, "base64url"), { name: "Ed25519" }, false, ["sign"]) } };
    });

    test("the platform can't add readers of its own, and taking the computer back revokes the key", async ({ page }) => {
        const { headers } = await consoleApi(API_URL, owner);

        //-- key sync only accepts more wraps, and only for endorsed keys in use
        const project = await db((client) => client.db().collection("project").findOne({ _id: new ObjectId(state.projectId) }));
        const goal = project!.goal as Envelope;
        const stranger = await agentKeys();
        const forged = await fetch(`${API_URL}/key-sync`, { method: "POST", headers, body: JSON.stringify({ items: [{ kind: "PROJECT_GOAL", id: state.projectId, envelope: { ...goal, wraps: [...goal.wraps, { to: stranger.keyId, enc: goal.wraps[0].enc, key: goal.wraps[0].key }] } }] }) });
        expect(forged.status).toBe(422);
        const rewritten = await fetch(`${API_URL}/key-sync`, { method: "POST", headers, body: JSON.stringify({ items: [{ kind: "PROJECT_GOAL", id: state.projectId, envelope: { ...goal, body: goal.body.slice(0, -4) + "AAAA" } }] }) });
        expect(rewritten.status).toBe(422);

        //-- an agent key the company key didn't endorse is refused
        const made = await agentKeys();
        const bad = await fetch(`${API_URL}/agent-keys`, {
            method: "POST",
            headers,
            body: JSON.stringify({ agentId: state.agentId, computerId: state.computerId, encryptionPublicKey: made.encryptionPublicKey, signingPublicKey: made.signingPublicKey, endorsement: b64(new Uint8Array(64)), sealedPrivate: goal }),
        });
        expect(bad.status).toBe(422);

        //-- take back: the key is revoked and fleet-host is told the agent left
        expect((await fetch(`${API_URL}/agent/${state.agentId}/computer`, { method: "DELETE", headers })).ok).toBeTruthy();
        const session = await hostSession(API_URL, state.computerId!);
        expect((await heartbeat(session.accessToken)).agents).toEqual([]);
        const revoked = await db((client) => client.db().collection("agentkey").findOne({ keyId: state.keys!.keyId }));
        expect(revoked?.status).toBe("REVOKED");
        expect((await (await fetch(`${API_URL}/agent-keys`, { headers })).json()).keys).toEqual([]);

        //-- content written afterwards isn't wrapped to it
        await signInConsole(page, CONSOLE_URL, owner);
        await page.goto(`${CONSOLE_URL}/knowledge`);
        await page.getByRole("tab", { name: /Project knowledge/ }).click();
        await page.getByRole("button", { name: "+ Add knowledge" }).click();
        await page.fill("#kn-n", "Runbook");
        await page.getByRole("button", { name: "Add knowledge", exact: true }).click();
        await expect(page.getByText("Runbook")).toBeVisible();
        await page.waitForTimeout(3_000);
        const item = await db((client) => client.db().collection("knowledgeitem").findOne({ projectId: new ObjectId(state.projectId) }));
        expect((item!.content as Envelope).wraps.map((wrap) => wrap.to)).not.toContain(state.keys!.keyId);
    });
});
