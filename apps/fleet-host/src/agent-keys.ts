import { createPrivateKey, createPublicKey } from "node:crypto";
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";

import { type EnvelopeData, openBytes } from "common/envelope-core";
import { agentKeyId, agentPrivateKeyContext, type AgentPrivateKeys, computerRecipientId, tenantKeyFingerprint, verifyAgentKeyEndorsement } from "common/key-ids";

import type { Logger } from "./log.js";

//-- One key pair per agent per computer (design/encryption-plan.md §2, §10). The owner's browser makes it at Give
//-- computer, endorses it and seals its private halves to this computer's key (pinned with the registration secret);
//-- fleet-host opens them and keeps them in the computer's root-only state directory, outside the agent's container
//-- and volume. The agent itself never holds the private key: it asks fleet-host to unwrap and sign (the key socket).

export interface TenantKeyPin {
    fingerprint: string;
    encryptionPublicKey: string;
    signingPublicKey: string;
}

export interface LocalAgentKey {
    agentId: string;
    keyId: string;
    encryptionPublicKey: string; //-- raw, base64url
    signingPublicKey: string;
    encryptionPrivateKey: string; //-- PKCS#8 PEM
    signingPrivateKey: string;
    createdAt: number;
    endorsed?: boolean; //-- the tenant key's endorsement was checked against the pinned key
}

export interface PlatformAgent {
    agentId: string;
    key?: { keyId: string; status: string; endorsement?: string; encryptionPublicKey?: string; signingPublicKey?: string; sealedPrivate?: EnvelopeData };
}

const fromB64 = (text: string) => new Uint8Array(Buffer.from(text, "base64url"));

//-- the platform's tenant key, if it is the pinned one (fingerprint recomputed from the public halves)
export const checkTenantKey = async (pinned: string, key: TenantKeyPin | undefined) =>
    !!key && key.fingerprint === pinned && (await tenantKeyFingerprint(fromB64(key.encryptionPublicKey), fromB64(key.signingPublicKey))) === pinned;

const AGENT_ID = /^[a-f0-9]{24}$/;

export class AgentKeyStore {
    constructor(readonly dir: string) {}

    private file(agentId: string) {
        if (!AGENT_ID.test(agentId)) throw new Error(`Not an agent id: ${agentId}`);
        return path.join(this.dir, `${agentId}.json`);
    }

    list(): LocalAgentKey[] {
        if (!existsSync(this.dir)) return [];
        return readdirSync(this.dir)
            .filter((entry) => entry.endsWith(".json"))
            .map((entry) => JSON.parse(readFileSync(path.join(this.dir, entry), "utf8")) as LocalAgentKey);
    }

    read(agentId: string): LocalAgentKey | undefined {
        const file = this.file(agentId);
        return existsSync(file) ? (JSON.parse(readFileSync(file, "utf8")) as LocalAgentKey) : undefined;
    }

    write(key: LocalAgentKey) {
        mkdirSync(this.dir, { recursive: true, mode: 0o700 });
        writeFileSync(this.file(key.agentId), JSON.stringify(key, null, 2), { mode: 0o600 });
    }

    remove(agentId: string) {
        rmSync(this.file(agentId), { force: true });
    }
}

const rawPublicOf = (privateKeyPem: string) => createPublicKey(createPrivateKey(privateKeyPem)).export({ format: "jwk" }).x;
const pemOf = (der: string) => createPrivateKey({ key: Buffer.from(der, "base64url"), format: "der", type: "pkcs8" }).export({ type: "pkcs8", format: "pem" }).toString();
const raw = (text: string) => new Uint8Array(Buffer.from(text, "base64url"));

//-- an X25519 key pair as WebCrypto keys (the envelope reader)
const readerOf = async (computerId: string, privateKeyPem: string) => {
    const publicRaw = rawPublicOf(privateKeyPem);
    if (!publicRaw) throw new Error("Could not read the computer key");
    return {
        id: computerRecipientId(computerId),
        keyPair: {
            publicKey: await crypto.subtle.importKey("raw", raw(publicRaw), { name: "X25519" }, true, []),
            privateKey: await crypto.subtle.importKey("pkcs8", new Uint8Array(createPrivateKey(privateKeyPem).export({ type: "pkcs8", format: "der" })), { name: "X25519" }, false, ["deriveBits"]),
        },
    };
};

export interface ReconcileDeps {
    store: AgentKeyStore;
    computerId: string;
    tenantKey: TenantKeyPin;
    //-- the computer's X25519 key (PKCS#8 PEM); unset for a computer registered before computer keys
    encryptionKeyPem?: string;
    log: Logger;
}

//-- Opens one agent key the owner's browser sealed to this computer, after checking it is the company's: the key id
//-- matches its public halves, the tenant key endorsed it for this agent on this computer, the envelope was written
//-- by the tenant key, and the private halves match the public ones.
export const openAgentKey = async (agentId: string, key: NonNullable<PlatformAgent["key"]>, deps: Omit<ReconcileDeps, "store" | "log">): Promise<LocalAgentKey> => {
    const { computerId, tenantKey, encryptionKeyPem } = deps;
    if (!encryptionKeyPem) throw new Error("this computer was registered before computer keys: register it again");
    if (!key.sealedPrivate || !key.endorsement || !key.encryptionPublicKey || !key.signingPublicKey) throw new Error("the key isn't complete");
    const keyId = await agentKeyId(raw(key.encryptionPublicKey), raw(key.signingPublicKey));
    if (keyId !== key.keyId) throw new Error("the key id doesn't match its public halves");
    if (!(await verifyAgentKeyEndorsement(tenantKey.signingPublicKey, { tenantFingerprint: tenantKey.fingerprint, agentId, computerId, keyId }, key.endorsement))) {
        throw new Error("the endorsement doesn't match the pinned company key");
    }
    const tenantSigning = await crypto.subtle.importKey("raw", raw(tenantKey.signingPublicKey), { name: "Ed25519" }, true, ["verify"]);
    const plain = await openBytes(key.sealedPrivate, {
        context: agentPrivateKeyContext(tenantKey.fingerprint, agentId, computerId, keyId),
        reader: await readerOf(computerId, encryptionKeyPem),
        verify: (writer) => (writer === tenantKey.fingerprint ? tenantSigning : undefined),
    });
    const sealed = JSON.parse(Buffer.from(plain).toString("utf8")) as AgentPrivateKeys;
    const encryptionPrivateKey = pemOf(sealed.encryptionPrivateKey);
    const signingPrivateKey = pemOf(sealed.signingPrivateKey);
    if (rawPublicOf(encryptionPrivateKey) !== key.encryptionPublicKey || rawPublicOf(signingPrivateKey) !== key.signingPublicKey) {
        throw new Error("the private halves don't match the public ones");
    }
    return { agentId, keyId, encryptionPublicKey: key.encryptionPublicKey, signingPublicKey: key.signingPublicKey, encryptionPrivateKey, signingPrivateKey, createdAt: Date.now(), endorsed: true };
};

//-- After each heartbeat: each agent this computer runs gets the key the owner's browser made for it (opened here);
//-- keys of agents that left are deleted. An agent without a key yet waits for the owner's console to make it.
export const reconcileAgentKeys = async (agents: PlatformAgent[], { store, log, ...deps }: ReconcileDeps) => {
    for (const local of store.list()) {
        if (!agents.some((agent) => agent.agentId === local.agentId && agent.key?.keyId === local.keyId)) {
            store.remove(local.agentId);
            log.info(`deleted the key of agent ${local.agentId}: it no longer runs on this computer with that key`);
        }
    }

    for (const agent of agents) {
        if (!agent.key || agent.key.status !== "ACTIVE") continue;
        if (store.read(agent.agentId)?.keyId === agent.key.keyId) continue;
        try {
            store.write(await openAgentKey(agent.agentId, agent.key, deps));
            log.info(`agent ${agent.agentId}'s key is here, endorsed by the company key`);
        } catch (error) {
            log.error(`agent ${agent.agentId}'s key can't be used: ${(error as Error).message}`);
        }
    }
};
