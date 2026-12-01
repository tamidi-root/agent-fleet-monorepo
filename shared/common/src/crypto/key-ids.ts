//-- Key ids and agent-key endorsements (design/encryption-plan.md §2). No decorators or framework imports: fleet-host
//-- bundles this file on its own (`common/key-ids`), and the browser and backend use the same functions.

import { type Bytes, concat, fromBase64Url, sha256, toBase64Url, utf8, type WebKey } from "./encoding";

//-- The tenant key's fingerprint: its id in envelopes, and what each computer pins at registration.
export const tenantKeyFingerprint = async (encryptionPublicKey: Bytes, signingPublicKey: Bytes) =>
    toBase64Url(await sha256(concat(utf8("agent-fleet/v1/tenant-key"), encryptionPublicKey, signingPublicKey)));

//-- An agent key's id (one key pair per agent per computer, made by the owner's browser at Give computer).
export const agentKeyId = async (encryptionPublicKey: Bytes, signingPublicKey: Bytes) =>
    toBase64Url(await sha256(concat(utf8("agent-fleet/v1/agent-key"), encryptionPublicKey, signingPublicKey)));

//-- What the tenant key signs to endorse an agent key: whose key it is, on which computer, for which company.
//-- The key id commits to both public halves.
export interface AgentKeyClaim {
    tenantFingerprint: string;
    agentId: string;
    computerId: string;
    keyId: string;
}

export const agentKeyEndorsementMessage = (claim: AgentKeyClaim) =>
    utf8(["agent-fleet/v1/agent-key-endorsement", claim.tenantFingerprint, claim.agentId, claim.computerId, claim.keyId].join("\n"));

export const endorseAgentKey = async (tenantSigningKey: WebKey, claim: AgentKeyClaim) =>
    toBase64Url(new Uint8Array(await crypto.subtle.sign("Ed25519", tenantSigningKey, agentKeyEndorsementMessage(claim))));

//-- `tenantSigningPublicKey`: the raw Ed25519 public key (base64url) of the pinned / own tenant key.
export const verifyAgentKeyEndorsement = async (tenantSigningPublicKey: string, claim: AgentKeyClaim, endorsement: string) => {
    try {
        const key = await crypto.subtle.importKey("raw", fromBase64Url(tenantSigningPublicKey), { name: "Ed25519" }, false, ["verify"]);
        return await crypto.subtle.verify("Ed25519", key, fromBase64Url(endorsement), agentKeyEndorsementMessage(claim));
    } catch {
        return false;
    }
};

//-- The claim behind a key the platform lists, with its id recomputed from the public halves (never taken on trust).
export const agentKeyClaim = async (tenantFingerprint: string, key: { agentId: string; computerId: string; encryptionPublicKey: string; signingPublicKey: string }): Promise<AgentKeyClaim> => ({
    tenantFingerprint,
    agentId: key.agentId,
    computerId: key.computerId,
    keyId: await agentKeyId(fromBase64Url(key.encryptionPublicKey), fromBase64Url(key.signingPublicKey)),
});

//-- A computer's encryption key (design/encryption-plan.md §10). The owner's browser makes a one-time secret when the
//-- computer is added and puts it in the registration command, which goes from the owner to the machine without the
//-- platform. fleet-host proves with it that the X25519 key it registers was made there: the proof is an HMAC the
//-- platform can't make for a key of its own. The browser checks it once and endorses the key with the tenant key;
//-- from then on agent keys are sealed to it, and the secret is no longer used.
const computerKeyMessage = (computerId: string, encryptionPublicKey: string) => utf8(["agent-fleet/v1/computer-key", computerId, encryptionPublicKey].join("\n"));

const hmacKey = (secret: Bytes, usage: "sign" | "verify") => crypto.subtle.importKey("raw", secret, { name: "HMAC", hash: "SHA-256" }, false, [usage]);

export const computerKeyProof = async (secret: Bytes, computerId: string, encryptionPublicKey: string) =>
    toBase64Url(new Uint8Array(await crypto.subtle.sign("HMAC", await hmacKey(secret, "sign"), computerKeyMessage(computerId, encryptionPublicKey))));

export const checkComputerKeyProof = async (secret: Bytes, computerId: string, encryptionPublicKey: string, proof: string) => {
    try {
        return await crypto.subtle.verify("HMAC", await hmacKey(secret, "verify"), fromBase64Url(proof), computerKeyMessage(computerId, encryptionPublicKey));
    } catch {
        return false;
    }
};

//-- What the tenant key signs to pin a computer's encryption key (any of the owner's devices trusts it after that)
export interface ComputerKeyClaim {
    tenantFingerprint: string;
    computerId: string;
    encryptionPublicKey: string;
}

const computerKeyEndorsementMessage = (claim: ComputerKeyClaim) =>
    utf8(["agent-fleet/v1/computer-key-endorsement", claim.tenantFingerprint, claim.computerId, claim.encryptionPublicKey].join("\n"));

export const endorseComputerKey = async (tenantSigningKey: WebKey, claim: ComputerKeyClaim) =>
    toBase64Url(new Uint8Array(await crypto.subtle.sign("Ed25519", tenantSigningKey, computerKeyEndorsementMessage(claim))));

export const verifyComputerKeyEndorsement = async (tenantSigningPublicKey: string, claim: ComputerKeyClaim, endorsement: string) => {
    try {
        const key = await crypto.subtle.importKey("raw", fromBase64Url(tenantSigningPublicKey), { name: "Ed25519" }, false, ["verify"]);
        return await crypto.subtle.verify("Ed25519", key, fromBase64Url(endorsement), computerKeyEndorsementMessage(claim));
    } catch {
        return false;
    }
};

//-- An agent's key pair is made in the owner's browser at Give computer and its private halves are sealed to the
//-- computer's key: the envelope's recipient id and context
export const computerRecipientId = (computerId: string) => `computer-${computerId}`;
export const agentPrivateKeyContext = (tenantFingerprint: string, agentId: string, computerId: string, keyId: string) =>
    `agent-fleet/v1/agent-private-key/${tenantFingerprint}/${agentId}/${computerId}/${keyId}`;

//-- the sealed private halves: PKCS#8 DER, base64url
export interface AgentPrivateKeys {
    encryptionPrivateKey: string;
    signingPrivateKey: string;
}
