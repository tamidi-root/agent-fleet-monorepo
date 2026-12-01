import { webcrypto } from "node:crypto";
import { mkdtempSync, rmSync, statSync } from "node:fs";
import os from "node:os";
import path from "node:path";

import { sealBytes } from "common/envelope-core";
import { agentKeyId, agentPrivateKeyContext, computerRecipientId, endorseAgentKey, tenantKeyFingerprint } from "common/key-ids";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { AgentKeyStore, checkTenantKey, type PlatformAgent, reconcileAgentKeys, type TenantKeyPin } from "../src/agent-keys.js";
import { generateEncryptionKey } from "../src/keys.js";
import type { Logger } from "../src/log.js";

const AGENT = "6b0d388d2f6984ae244d797a";
const OTHER = "6b0d388d2f6984ae244d7900";
const b64 = (bytes: ArrayBuffer | Uint8Array) => Buffer.from(bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes)).toString("base64url");
const raw = (text: string) => new Uint8Array(Buffer.from(text, "base64url"));

const isPair = (value: object): value is webcrypto.CryptoKeyPair => "privateKey" in value && "publicKey" in value;

const tenant = async () => {
    const encryption = await crypto.subtle.generateKey({ name: "X25519" }, true, ["deriveBits"]);
    const signing = await crypto.subtle.generateKey({ name: "Ed25519" }, true, ["sign", "verify"]);
    if (!isPair(encryption) || !isPair(signing)) throw new Error("keys");
    const encryptionPublicKey = new Uint8Array(await crypto.subtle.exportKey("raw", encryption.publicKey));
    const signingPublicKey = new Uint8Array(await crypto.subtle.exportKey("raw", signing.publicKey));
    const pin: TenantKeyPin = { fingerprint: await tenantKeyFingerprint(encryptionPublicKey, signingPublicKey), encryptionPublicKey: b64(encryptionPublicKey), signingPublicKey: b64(signingPublicKey) };
    return { pin, signingKey: signing.privateKey };
};

//-- what the owner's browser does at Give computer: the agent's key pair, endorsed, its private halves sealed to the
//-- computer's key by the tenant key
const browserKey = async (options: { agentId: string; computerId: string; pin: TenantKeyPin; signingKey: webcrypto.CryptoKey; computerPublicKey: string; writer?: { id: string; signingKey: webcrypto.CryptoKey } }) => {
    const encryption = await crypto.subtle.generateKey({ name: "X25519" }, true, ["deriveBits"]);
    const signing = await crypto.subtle.generateKey({ name: "Ed25519" }, true, ["sign", "verify"]);
    if (!isPair(encryption) || !isPair(signing)) throw new Error("keys");
    const encryptionPublicKey = b64(await crypto.subtle.exportKey("raw", encryption.publicKey));
    const signingPublicKey = b64(await crypto.subtle.exportKey("raw", signing.publicKey));
    const keyId = await agentKeyId(raw(encryptionPublicKey), raw(signingPublicKey));
    const endorsement = await endorseAgentKey(options.signingKey, { tenantFingerprint: options.pin.fingerprint, agentId: options.agentId, computerId: options.computerId, keyId });
    const privateHalves = { encryptionPrivateKey: b64(await crypto.subtle.exportKey("pkcs8", encryption.privateKey)), signingPrivateKey: b64(await crypto.subtle.exportKey("pkcs8", signing.privateKey)) };
    const sealedPrivate = await sealBytes(new TextEncoder().encode(JSON.stringify(privateHalves)), {
        context: agentPrivateKeyContext(options.pin.fingerprint, options.agentId, options.computerId, keyId),
        recipients: [{ id: computerRecipientId(options.computerId), publicKey: await crypto.subtle.importKey("raw", raw(options.computerPublicKey), { name: "X25519" }, true, []) }],
        writer: options.writer ?? { id: options.pin.fingerprint, signingKey: options.signingKey },
    });
    return { keyId, status: "ACTIVE", endorsement, encryptionPublicKey, signingPublicKey, sealedPrivate };
};

let dir: string;
let store: AgentKeyStore;
let lines: string[];
const log: Logger = { info: (message) => lines.push(`info ${message}`), warn: (message) => lines.push(`warn ${message}`), error: (message) => lines.push(`error ${message}`) };

beforeEach(() => {
    dir = mkdtempSync(path.join(os.tmpdir(), "fleet-host-keys-"));
    store = new AgentKeyStore(path.join(dir, "agents"));
    lines = [];
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

describe("tenant key pin", () => {
    it("accepts the pinned key only, with its fingerprint recomputed", async () => {
        const { pin } = await tenant();
        expect(await checkTenantKey(pin.fingerprint, pin)).toBe(true);
        expect(await checkTenantKey(pin.fingerprint, undefined)).toBe(false);

        //-- the platform's own key, even labelled with the pinned fingerprint
        const other = (await tenant()).pin;
        expect(await checkTenantKey(pin.fingerprint, { ...other, fingerprint: pin.fingerprint })).toBe(false);
        expect(await checkTenantKey(pin.fingerprint, { ...pin, signingPublicKey: other.signingPublicKey })).toBe(false);
    });
});

describe("agent keys", () => {
    it("opens the key the owner's browser sealed to this computer and keeps it root-only", async () => {
        const { pin, signingKey } = await tenant();
        const computer = generateEncryptionKey();
        const key = await browserKey({ agentId: AGENT, computerId: "c1", pin, signingKey, computerPublicKey: computer.publicKey });
        await reconcileAgentKeys([{ agentId: AGENT, key }], { store, computerId: "c1", tenantKey: pin, encryptionKeyPem: computer.privateKeyPem, log });

        const local = store.read(AGENT)!;
        expect(local).toMatchObject({ keyId: key.keyId, encryptionPublicKey: key.encryptionPublicKey, signingPublicKey: key.signingPublicKey, endorsed: true });
        expect(local.encryptionPrivateKey).toContain("PRIVATE KEY");
        expect(statSync(path.join(dir, "agents", `${AGENT}.json`)).mode & 0o777).toBe(0o600);

        //-- the same key next time: kept, not opened again
        lines = [];
        await reconcileAgentKeys([{ agentId: AGENT, key }], { store, computerId: "c1", tenantKey: pin, encryptionKeyPem: computer.privateKeyPem, log });
        expect(lines).toEqual([]);
    });

    it("waits while the owner's console hasn't made the key yet", async () => {
        const { pin } = await tenant();
        await reconcileAgentKeys([{ agentId: AGENT }], { store, computerId: "c1", tenantKey: pin, encryptionKeyPem: generateEncryptionKey().privateKeyPem, log });
        expect(store.read(AGENT)).toBeUndefined();
        expect(lines).toEqual([]);
    });

    it("uses only keys the pinned company key made for this agent on this computer", async () => {
        const { pin, signingKey } = await tenant();
        const computer = generateEncryptionKey();
        const deps = { store, computerId: "c1", tenantKey: pin, encryptionKeyPem: computer.privateKeyPem, log };
        const refused = async (key: NonNullable<PlatformAgent["key"]>, reason: RegExp) => {
            lines = [];
            await reconcileAgentKeys([{ agentId: AGENT, key }], deps);
            expect(store.read(AGENT)).toBeUndefined();
            expect(lines.at(-1)).toMatch(reason);
        };

        //-- a key made by someone else (the platform): its own endorsement and envelope
        const stranger = await tenant();
        await refused(await browserKey({ agentId: AGENT, computerId: "c1", pin, signingKey: stranger.signingKey, computerPublicKey: computer.publicKey }), /doesn't match the pinned company key/);
        //-- endorsed by the company, but the envelope written by another key
        await refused(
            await browserKey({ agentId: AGENT, computerId: "c1", pin, signingKey, computerPublicKey: computer.publicKey, writer: { id: stranger.pin.fingerprint, signingKey: stranger.signingKey } }),
            /Unknown writer/,
        );
        //-- made for this agent on another computer
        await refused(await browserKey({ agentId: AGENT, computerId: "c2", pin, signingKey, computerPublicKey: computer.publicKey }), /doesn't match the pinned company key/);
        //-- public halves swapped for others
        const good = await browserKey({ agentId: AGENT, computerId: "c1", pin, signingKey, computerPublicKey: computer.publicKey });
        const other = await browserKey({ agentId: AGENT, computerId: "c1", pin, signingKey, computerPublicKey: computer.publicKey });
        await refused({ ...good, encryptionPublicKey: other.encryptionPublicKey }, /key id doesn't match/);
        //-- sealed to another computer's key
        await refused(await browserKey({ agentId: AGENT, computerId: "c1", pin, signingKey, computerPublicKey: generateEncryptionKey().publicKey }), /can't be used/);
    });

    it("a computer registered before computer keys can't open agent keys", async () => {
        const { pin, signingKey } = await tenant();
        const key = await browserKey({ agentId: AGENT, computerId: "c1", pin, signingKey, computerPublicKey: generateEncryptionKey().publicKey });
        await reconcileAgentKeys([{ agentId: AGENT, key }], { store, computerId: "c1", tenantKey: pin, log });
        expect(store.read(AGENT)).toBeUndefined();
        expect(lines.at(-1)).toMatch(/register it again/);
    });

    it("deletes the key of an agent that left, and replaces a key the owner's browser made again", async () => {
        const { pin, signingKey } = await tenant();
        const computer = generateEncryptionKey();
        const deps = { store, computerId: "c1", tenantKey: pin, encryptionKeyPem: computer.privateKeyPem, log };
        const make = (agentId: string) => browserKey({ agentId, computerId: "c1", pin, signingKey, computerPublicKey: computer.publicKey });
        const [first, otherKey] = [await make(AGENT), await make(OTHER)];
        await reconcileAgentKeys([{ agentId: AGENT, key: first }, { agentId: OTHER, key: otherKey }], deps);
        expect(store.read(OTHER)!.keyId).toBe(otherKey.keyId);

        const second = await make(AGENT);
        await reconcileAgentKeys([{ agentId: AGENT, key: second }], deps);
        expect(store.read(AGENT)!.keyId).toBe(second.keyId);
        expect(store.read(OTHER)).toBeUndefined();
    });

    it("refuses anything that isn't an agent id as a file name", () => {
        expect(() => store.read("../../etc/passwd")).toThrow("Not an agent id");
    });
});
