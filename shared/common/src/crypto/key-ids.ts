//-- Key ids and agent-key endorsements (design/encryption-plan.md §2). No decorators or framework imports: fleet-host
//-- bundles this file on its own (`common/key-ids`), and the browser and backend use the same functions.

import { type Bytes, concat, fromBase64Url, sha256, toBase64Url, utf8, type WebKey } from "./encoding";

//-- The tenant key's fingerprint: its id in envelopes, and what each computer pins at registration.
export const tenantKeyFingerprint = async (encryptionPublicKey: Bytes, signingPublicKey: Bytes) =>
    toBase64Url(await sha256(concat(utf8("agent-fleet/v1/tenant-key"), encryptionPublicKey, signingPublicKey)));

//-- An agent key's id (one key pair per agent per computer, made by fleet-host at Give computer).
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
