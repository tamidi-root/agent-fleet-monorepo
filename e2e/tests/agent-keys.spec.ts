import { createHash, createPublicKey, verify } from "node:crypto";

import { Aes256Gcm, CipherSuite, DhkemX25519HkdfSha256, HkdfSha256 } from "@hpke/core";
import { expect, test, type Page } from "@playwright/test";
import { MongoClient, ObjectId } from "mongodb";

import { agentKeyPairingCode } from "../../shared/common/src/crypto/key-ids";
import { API_URL, CONSOLE_URL, E2E_DB } from "../playwright.config";
import { completeSetup, consoleApi, hostSession, registerComputer, signInConsole, signInWithNewCompany } from "../support/helpers.mjs";

//-- Phase 2 of design/encryption-plan.md end to end, with a stand-in fleet-host: the agent key made at Give computer is
//-- endorsed by the owner's console, then the agent (its private key) can open what it should read and nothing else.
const owner = `keys-${Date.now()}@example.com`;
const DOMAIN = "hotmail.com";
const GOAL = "Rebuild the billing service in Go.";
const AI_KEY = "sk-ant-api03-e2e-agent-card-7Hq2";
const MAILBOX_PASSWORD = "e2e-mailbox-secret-81";

type Envelope = { v: number; wraps: { to: string; enc: string; key: string }[]; nonce: string; body: string; by: string; sig: string };
const b64 = (bytes: ArrayBuffer | Uint8Array) => Buffer.from(bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes)).toString("base64url");
const isPair = (value: object): value is CryptoKeyPair => "privateKey" in value && "publicKey" in value;

//-- what fleet-host makes: an X25519 pair (reads) and an Ed25519 pair (signs)
const agentKeys = async () => {
    const encryption = await crypto.subtle.generateKey({ name: "X25519" }, true, ["deriveBits"]);
    const signing = await crypto.subtle.generateKey({ name: "Ed25519" }, true, ["sign", "verify"]);
    if (!isPair(encryption) || !isPair(signing)) throw new Error("keys");
    const encryptionPublicKey = new Uint8Array(await crypto.subtle.exportKey("raw", encryption.publicKey));
    const signingPublicKey = new Uint8Array(await crypto.subtle.exportKey("raw", signing.publicKey));
    const keyId = b64(createHash("sha256").update(Buffer.concat([Buffer.from("agent-fleet/v1/agent-key"), encryptionPublicKey, signingPublicKey])).digest());
    return { encryption, signing, keyId, encryptionPublicKey: b64(encryptionPublicKey), signingPublicKey: b64(signingPublicKey) };
};

//-- the agent's side of an envelope: unwrap the data key with its private key, then decrypt the body
const openAsAgent = async (envelope: Envelope, keyId: string, keyPair: CryptoKeyPair, context: string) => {
    const wrap = envelope.wraps.find((item) => item.to === keyId);
    if (!wrap) throw new Error("not addressed to this agent");
    const suite = new CipherSuite({ kem: new DhkemX25519HkdfSha256(), kdf: new HkdfSha256(), aead: new Aes256Gcm() });
    const aad = Buffer.from(context);
    const dataKey = await suite.open({ recipientKey: keyPair, enc: Buffer.from(wrap.enc, "base64url"), info: Buffer.from("agent-fleet/v1/envelope-wrap") }, Buffer.from(wrap.key, "base64url"), aad);
    const aes = await crypto.subtle.importKey("raw", dataKey, "AES-GCM", false, ["decrypt"]);
    const plain = await crypto.subtle.decrypt({ name: "AES-GCM", iv: Buffer.from(envelope.nonce, "base64url"), additionalData: aad }, aes, Buffer.from(envelope.body, "base64url"));
    return JSON.parse(Buffer.from(plain).toString("utf8"));
};

const heartbeat = async (accessToken: string) =>
    (await (await fetch(`${API_URL}/host/heartbeat`, { method: "POST", headers: { "content-type": "application/json", authorization: `Bearer ${accessToken}` }, body: JSON.stringify({ version: "0.1.0" }) })).json()) as {
        agents?: { agentId: string; key?: { keyId: string; status: string; endorsement?: string } }[];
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
    const state: { tenantId?: string; agentId?: string; computerId?: string; keys?: Awaited<ReturnType<typeof agentKeys>>; projectId?: string } = {};

    test("set up a company with an AI key and an engineer with a mailbox password", async ({ page }) => {
        await signInWithNewCompany(page, CONSOLE_URL, { email: owner, company: "Keys Co", domain: DOMAIN });
        await completeSetup(API_URL, owner, { computer: false });
        state.computerId = await registerComputer(API_URL, owner, "keys-server");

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

    test("Give computer: fleet-host's key for the agent is endorsed once the owner types its pairing code", async ({ page }) => {
        const { headers } = await consoleApi(API_URL, owner);
        const given = await fetch(`${API_URL}/agent/${state.agentId}/computer`, { method: "PUT", headers, body: JSON.stringify({ computerId: state.computerId }) });
        expect(given.ok).toBeTruthy();

        //-- fleet-host: the platform's company key is the one in the register command, and the computer runs Kim
        const session = await hostSession(API_URL, state.computerId!);
        const fingerprint = (await (await fetch(`${API_URL}/tenant/current`, { headers })).json()).keyFingerprint;
        expect(session.tenantKey?.fingerprint).toBe(fingerprint);
        expect((await heartbeat(session.accessToken)).agents).toEqual([{ agentId: state.agentId }]);

        state.keys = await agentKeys();
        const submitted = await fetch(`${API_URL}/host/agent-key`, {
            method: "POST",
            headers: { "content-type": "application/json", authorization: `Bearer ${session.accessToken}` },
            body: JSON.stringify({ agentId: state.agentId, encryptionPublicKey: state.keys.encryptionPublicKey, signingPublicKey: state.keys.signingPublicKey }),
        });
        expect(await submitted.json()).toEqual({ keyId: state.keys.keyId, status: "PENDING" });

        //-- never endorsed on its own: the platform could have listed a key it made itself
        await signInConsole(page, CONSOLE_URL, owner);
        await page.goto(`${CONSOLE_URL}/team/${state.agentId}`);
        await page.waitForTimeout(3_000);
        expect((await heartbeat(session.accessToken)).agents?.[0]?.key?.status).toBe("PENDING");

        //-- the owner types the pairing code fleet-host shows on the computer (`fleet-host status`)
        const confirm = page.getByLabel("Confirm Kim's key");
        await expect(confirm).toBeVisible();
        await confirm.fill("not-a-code");
        await page.getByRole("button", { name: "Confirm", exact: true }).click();
        await expect(page.getByRole("alert")).toContainText("12 letters and digits");
        await confirm.fill(await agentKeyPairingCode((await agentKeys()).keyId));
        await page.getByRole("button", { name: "Confirm", exact: true }).click();
        await expect(page.getByRole("alert")).toContainText("doesn't match the key waiting for this agent");
        await confirm.fill((await agentKeyPairingCode(state.keys.keyId)).toLowerCase());
        await page.getByRole("button", { name: "Confirm", exact: true }).click();
        await expect(page.getByText("Key confirmed", { exact: true })).toBeVisible();

        const key = (await heartbeat(session.accessToken)).agents![0].key!;
        expect(key.status).toBe("ACTIVE");
        expect(key.keyId).toBe(state.keys.keyId);

        //-- what fleet-host checks: signed by the pinned company key, for this agent on this computer
        const message = ["agent-fleet/v1/agent-key-endorsement", fingerprint, state.agentId, state.computerId, state.keys.keyId].join("\n");
        const signingKey = createPublicKey({ key: { kty: "OKP", crv: "Ed25519", x: session.tenantKey!.signingPublicKey }, format: "jwk" });
        expect(verify(null, Buffer.from(message), signingKey, Buffer.from(key.endorsement!, "base64url"))).toBe(true);
        expect(verify(null, Buffer.from(message.replace(state.computerId!, "000000000000000000000000")), signingKey, Buffer.from(key.endorsement!, "base64url"))).toBe(false);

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

        //-- an endorsement the company key didn't make is refused
        const keys = (await (await fetch(`${API_URL}/agent-keys`, { headers })).json()).keys;
        const bad = await fetch(`${API_URL}/agent-keys/${keys[0].id}/endorse`, { method: "POST", headers, body: JSON.stringify({ endorsement: b64(new Uint8Array(64)) }) });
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
        await page.goto(`${CONSOLE_URL}/projects/${state.projectId}`);
        await page.getByRole("tab", { name: "Knowledge" }).click();
        await page.getByRole("button", { name: "+ Add knowledge" }).click();
        await page.fill("#kn-n", "Runbook");
        await page.getByRole("button", { name: "Add knowledge", exact: true }).click();
        await expect(page.getByText("Runbook")).toBeVisible();
        await page.waitForTimeout(3_000);
        const item = await db((client) => client.db().collection("knowledgeitem").findOne({ projectId: new ObjectId(state.projectId) }));
        expect((item!.content as Envelope).wraps.map((wrap) => wrap.to)).not.toContain(state.keys!.keyId);
    });
});
