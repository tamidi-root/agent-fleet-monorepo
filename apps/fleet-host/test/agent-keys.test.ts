import { webcrypto } from "node:crypto";
import { mkdtempSync, rmSync, statSync } from "node:fs";
import os from "node:os";
import path from "node:path";

import { agentKeyPairingCode, endorseAgentKey, tenantKeyFingerprint } from "common/key-ids";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { AgentKeyStore, checkTenantKey, type PlatformAgent, reconcileAgentKeys, type TenantKeyPin } from "../src/agent-keys.js";
import type { Logger } from "../src/log.js";

const AGENT = "6b0d388d2f6984ae244d797a";
const OTHER = "6b0d388d2f6984ae244d7900";
const b64 = (bytes: ArrayBuffer) => Buffer.from(bytes).toString("base64url");

const isPair = (value: object): value is webcrypto.CryptoKeyPair => "privateKey" in value && "publicKey" in value;

const tenant = async () => {
    const encryption = await crypto.subtle.generateKey({ name: "X25519" }, true, ["deriveBits"]);
    const signing = await crypto.subtle.generateKey({ name: "Ed25519" }, true, ["sign", "verify"]);
    if (!isPair(encryption) || !isPair(signing)) throw new Error("keys");
    const encryptionPublicKey = new Uint8Array(await crypto.subtle.exportKey("raw", encryption.publicKey));
    const signingPublicKey = new Uint8Array(await crypto.subtle.exportKey("raw", signing.publicKey));
    const pin: TenantKeyPin = { fingerprint: await tenantKeyFingerprint(encryptionPublicKey, signingPublicKey), encryptionPublicKey: b64(encryptionPublicKey.buffer), signingPublicKey: b64(signingPublicKey.buffer) };
    return { pin, signingKey: signing.privateKey };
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
    it("makes a key for a new agent, sends its public halves, and keeps the private halves root-only", async () => {
        const { pin } = await tenant();
        const sent: unknown[] = [];
        await reconcileAgentKeys([{ agentId: AGENT }], { store, computerId: "c1", tenantKey: pin, submit: async (body) => sent.push(body), log });

        const local = store.read(AGENT)!;
        expect(local.keyId).toMatch(/^[A-Za-z0-9_-]{43}$/);
        expect(sent).toEqual([{ agentId: AGENT, encryptionPublicKey: local.encryptionPublicKey, signingPublicKey: local.signingPublicKey }]);
        expect(JSON.stringify(sent)).not.toContain("PRIVATE KEY");
        expect(statSync(path.join(dir, "agents", `${AGENT}.json`)).mode & 0o777).toBe(0o600);
        //-- the pairing code the owner confirms in the console is shown on the machine
        expect(lines).toContain(`info made a key for agent ${AGENT}: pairing code ${await agentKeyPairingCode(local.keyId)} (also in: fleet-host status)`);

        //-- the platform has it now: not sent again
        await reconcileAgentKeys([{ agentId: AGENT, key: { keyId: local.keyId, status: "PENDING" } }], { store, computerId: "c1", tenantKey: pin, submit: async (body) => sent.push(body), log });
        expect(sent).toHaveLength(1);
    });

    it("trusts an endorsement only from the pinned company key", async () => {
        const { pin, signingKey } = await tenant();
        const submit = async () => undefined;
        await reconcileAgentKeys([{ agentId: AGENT }], { store, computerId: "c1", tenantKey: pin, submit, log });
        const local = store.read(AGENT)!;
        const claim = { tenantFingerprint: pin.fingerprint, agentId: AGENT, computerId: "c1", keyId: local.keyId };

        const forged = await endorseAgentKey((await tenant()).signingKey, claim);
        await reconcileAgentKeys([{ agentId: AGENT, key: { keyId: local.keyId, status: "ACTIVE", endorsement: forged } }], { store, computerId: "c1", tenantKey: pin, submit, log });
        expect(store.read(AGENT)!.endorsed).toBeFalsy();
        expect(lines.at(-1)).toMatch(/^error .*doesn't match the pinned company key/);

        //-- signed for another computer
        const elsewhere = await endorseAgentKey(signingKey, { ...claim, computerId: "c2" });
        await reconcileAgentKeys([{ agentId: AGENT, key: { keyId: local.keyId, status: "ACTIVE", endorsement: elsewhere } }], { store, computerId: "c1", tenantKey: pin, submit, log });
        expect(store.read(AGENT)!.endorsed).toBeFalsy();

        const endorsement = await endorseAgentKey(signingKey, claim);
        await reconcileAgentKeys([{ agentId: AGENT, key: { keyId: local.keyId, status: "ACTIVE", endorsement } }], { store, computerId: "c1", tenantKey: pin, submit, log });
        expect(store.read(AGENT)!.endorsed).toBe(true);
    });

    it("deletes the key of an agent that left the computer, and makes a new one if it comes back", async () => {
        const { pin } = await tenant();
        const submit = async () => undefined;
        const agents: PlatformAgent[] = [{ agentId: AGENT }, { agentId: OTHER }];
        await reconcileAgentKeys(agents, { store, computerId: "c1", tenantKey: pin, submit, log });
        const first = store.read(AGENT)!.keyId;

        await reconcileAgentKeys([{ agentId: OTHER }], { store, computerId: "c1", tenantKey: pin, submit, log });
        expect(store.read(AGENT)).toBeUndefined();
        expect(store.read(OTHER)).toBeDefined();

        await reconcileAgentKeys([{ agentId: AGENT }], { store, computerId: "c1", tenantKey: pin, submit, log });
        expect(store.read(AGENT)!.keyId).not.toBe(first);
        expect(store.read(OTHER)).toBeUndefined();
    });

    it("refuses anything that isn't an agent id as a file name", () => {
        expect(() => store.read("../../etc/passwd")).toThrow("Not an agent id");
    });
});
