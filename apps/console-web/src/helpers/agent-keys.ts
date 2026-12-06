import { getAPI } from "@clairejs/client";

import { AgentKeyApi, AgentKeyStatus, agentKeyClaim, type EnvelopeRecipient, type EnvelopeVerifier, fromBase64Url, toBase64Url, verifyAgentKeyEndorsement, type WebKey } from "common";

import { unlockedKeys } from "./keys";

//-- The company's agent keys this browser trusts: only those the company key endorsed, checked here (the platform can't
//-- slip a key in). Used to seal for agents and to check what they wrote.
export interface CompanyKeys {
    recipientsOf: (agentIds: string[]) => EnvelopeRecipient[];
    verify: (keyId: string) => WebKey | undefined;
    //-- only the tenant key and these agents' keys
    verifyFrom: (agentIds: string[]) => EnvelopeVerifier;
}

export const loadCompanyKeys = async (): Promise<CompanyKeys> => {
    const keys = unlockedKeys();
    const signingPublicKey = toBase64Url(new Uint8Array(await crypto.subtle.exportKey("raw", keys.signing.publicKey)));
    const verifiers = new Map<string, WebKey>([[keys.id, keys.signing.publicKey]]);
    const owners = new Map<string, string>();
    const recipients: { agentId: string; recipient: EnvelopeRecipient }[] = [];
    for (const key of (await getAPI(AgentKeyApi).listKeys())?.keys || []) {
        if (key.status !== AgentKeyStatus.ACTIVE || !key.endorsement) continue;
        const claim = await agentKeyClaim(keys.id, key);
        if (claim.keyId !== key.keyId || !(await verifyAgentKeyEndorsement(signingPublicKey, claim, key.endorsement))) continue;
        verifiers.set(key.keyId, await crypto.subtle.importKey("raw", fromBase64Url(key.signingPublicKey), { name: "Ed25519" }, true, ["verify"]));
        owners.set(key.keyId, key.agentId);
        recipients.push({ agentId: key.agentId, recipient: { id: key.keyId, publicKey: await crypto.subtle.importKey("raw", fromBase64Url(key.encryptionPublicKey), { name: "X25519" }, true, []) } });
    }
    return {
        recipientsOf: (agentIds) => recipients.filter((item) => agentIds.includes(item.agentId)).map((item) => item.recipient),
        verify: (keyId) => verifiers.get(keyId),
        verifyFrom: (agentIds) => (keyId) => (keyId === keys.id || agentIds.includes(owners.get(keyId) || "") ? verifiers.get(keyId) : undefined),
    };
};
