import { generateKeyPairSync } from "node:crypto";
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";

import { agentKeyId, agentKeyPairingCode, tenantKeyFingerprint, verifyAgentKeyEndorsement } from "common/key-ids";

import type { Logger } from "./log.js";

//-- One key pair per agent per computer (design/encryption-plan.md §2). fleet-host makes it at Give computer and keeps
//-- the private halves in the computer's root-only state directory, outside the agent's container and volume; the
//-- platform gets the public halves, and the owner's browser endorses them with the tenant key. The agent itself never
//-- holds the private key: it asks fleet-host to unwrap and sign (with the runtime).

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
    key?: { keyId: string; status: string; endorsement?: string };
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

const rawPublic = (key: { export: (options: { format: "jwk" }) => { x?: string } }) => {
    const x = key.export({ format: "jwk" }).x;
    if (!x) throw new Error("Could not read the public key");
    return x;
};

export const createAgentKey = async (agentId: string, now = Date.now()): Promise<LocalAgentKey> => {
    const encryption = generateKeyPairSync("x25519");
    const signing = generateKeyPairSync("ed25519");
    const encryptionPublicKey = rawPublic(encryption.publicKey);
    const signingPublicKey = rawPublic(signing.publicKey);
    return {
        agentId,
        keyId: await agentKeyId(fromB64(encryptionPublicKey), fromB64(signingPublicKey)),
        encryptionPublicKey,
        signingPublicKey,
        encryptionPrivateKey: encryption.privateKey.export({ type: "pkcs8", format: "pem" }).toString(),
        signingPrivateKey: signing.privateKey.export({ type: "pkcs8", format: "pem" }).toString(),
        createdAt: now,
    };
};

export interface ReconcileDeps {
    store: AgentKeyStore;
    computerId: string;
    tenantKey: TenantKeyPin;
    submit: (body: { agentId: string; encryptionPublicKey: string; signingPublicKey: string }) => Promise<unknown>;
    log: Logger;
}

//-- After each heartbeat: a key for each agent this computer runs, the platform told about it, its endorsement
//-- checked against the pinned tenant key; keys of agents that left are deleted.
export const reconcileAgentKeys = async (agents: PlatformAgent[], { store, computerId, tenantKey, submit, log }: ReconcileDeps) => {
    for (const local of store.list()) {
        if (!agents.some((agent) => agent.agentId === local.agentId)) {
            store.remove(local.agentId);
            log.info(`deleted the key of agent ${local.agentId}: it no longer runs on this computer`);
        }
    }

    for (const agent of agents) {
        let local = store.read(agent.agentId);
        if (!local) {
            local = await createAgentKey(agent.agentId);
            store.write(local);
            //-- the code the owner types in the console to confirm this key is the one made here
            log.info(`made a key for agent ${agent.agentId}: pairing code ${await agentKeyPairingCode(local.keyId)} (also in: fleet-host status)`);
        }

        if (agent.key?.keyId !== local.keyId) {
            const key = local;
            try {
                await submit({ agentId: key.agentId, encryptionPublicKey: key.encryptionPublicKey, signingPublicKey: key.signingPublicKey });
                log.info(`sent agent ${agent.agentId}'s public key; waiting for the owner's console to endorse it`);
            } catch (error) {
                //-- a revoked key can't come back: make a new one next time
                if (/revoked/i.test((error as Error).message)) store.remove(agent.agentId);
                log.warn(`could not send agent ${agent.agentId}'s key (${(error as Error).message})`);
            }
            continue;
        }

        if (agent.key.status === "ACTIVE" && agent.key.endorsement && !local.endorsed) {
            const claim = { tenantFingerprint: tenantKey.fingerprint, agentId: agent.agentId, computerId, keyId: local.keyId };
            if (await verifyAgentKeyEndorsement(tenantKey.signingPublicKey, claim, agent.key.endorsement)) {
                store.write({ ...local, endorsed: true });
                log.info(`agent ${agent.agentId}'s key is endorsed by the company key`);
            } else {
                log.error(`agent ${agent.agentId}'s key endorsement doesn't match the pinned company key: not using it`);
            }
        }
    }
};
