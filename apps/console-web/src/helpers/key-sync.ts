import { getAPI } from "@clairejs/client";

import {
    addReader,
    AgentKeyApi,
    agentKeyClaim,
    agentKeyPairingCode,
    AgentKeyStatus,
    contentContext,
    endorseAgentKey,
    type EnvelopeRecipient,
    fromBase64Url,
    type KeySyncItem,
    KeySyncKind,
    type KeySyncUpdate,
    normalizePairingCode,
    type TenantKeys,
    tenantReader,
    toBase64Url,
    verifyAgentKeyEndorsement,
} from "common";

import { unlockedKeys, unlockedTenantId } from "./keys";

//-- Key sync (design/encryption-plan.md §4), run by the owner's browser while the console is open and unlocked: adds
//-- wraps so each envelope can be read by the agent keys that should read it (the platform lists what is missing).
//-- Only keys endorsed by this browser's own tenant key are ever wrapped to, and a key is endorsed only when the owner
//-- confirms it with the pairing code shown on the computer (confirmAgentKey): a key the platform made itself has no
//-- such code, so it can't get a reader. New content is sealed to the tenant key and widened here a moment later.

const EVERY_MS = 20_000;
const SOON_MS = 1_500;
const BATCH = 100;

const contextOf = (tenantId: string, item: KeySyncItem) => {
    switch (item.kind) {
        case KeySyncKind.PROJECT_GOAL:
            return item.projectId && contentContext.projectGoal(tenantId, item.projectId);
        case KeySyncKind.KNOWLEDGE:
            return item.projectId && item.knowledgeKind && contentContext.knowledge(tenantId, item.projectId, item.knowledgeKind);
        case KeySyncKind.CONNECTOR:
            return item.connectorRef && contentContext.connector(tenantId, item.connectorRef, "details");
        case KeySyncKind.CONNECTOR_SECRET:
            return item.connectorRef && contentContext.connector(tenantId, item.connectorRef, "secret");
        case KeySyncKind.PROJECT_CONNECTOR:
            //-- settings moved from a project channel stay sealed under the channel's context until they are saved again
            if (item.legacyChannel) return item.projectId && item.channelType && contentContext.channel(tenantId, item.projectId, item.channelType);
            return item.projectId && item.connectorRef && contentContext.projectConnector(tenantId, item.projectId, item.connectorRef);
        case KeySyncKind.AI_PROVIDER:
            return item.providerType && contentContext.aiProvider(tenantId, item.providerType);
        case KeySyncKind.AGENT_MAILBOX:
            return item.agentEmail && contentContext.agentMailbox(tenantId, item.agentEmail);
    }
};

const signingPublicKeyOf = async (keys: TenantKeys) => toBase64Url(new Uint8Array(await crypto.subtle.exportKey("raw", keys.signing.publicKey)));

//-- The owner typed the pairing code fleet-host shows for this agent: endorse the waiting key with that code. The code
//-- is recomputed from the key's public halves, never taken from the platform.
export const confirmAgentKey = async (agentId: string, typed: string): Promise<"confirmed" | "mismatch" | "format"> => {
    const code = normalizePairingCode(typed);
    if (!code) return "format";
    const keys = unlockedKeys();
    const listed = (await getAPI(AgentKeyApi).listKeys())?.keys || [];
    for (const key of listed.filter((item) => item.agentId === agentId && item.status === AgentKeyStatus.PENDING)) {
        const claim = await agentKeyClaim(keys.id, key);
        if (claim.keyId !== key.keyId || (await agentKeyPairingCode(claim.keyId)) !== code) continue;
        await getAPI(AgentKeyApi).endorse(key.id, { endorsement: await endorseAgentKey(keys.signing.privateKey, claim) });
        requestKeySync();
        return "confirmed";
    }
    return "mismatch";
};

const addWraps = async (keys: TenantKeys, tenantId: string) => {
    const sync = await getAPI(AgentKeyApi).getKeySync();
    if (!sync?.items.length) return;

    const signingPublicKey = await signingPublicKeyOf(keys);
    const recipients = new Map<string, EnvelopeRecipient>();
    for (const key of sync.keys) {
        const claim = await agentKeyClaim(keys.id, key);
        if (claim.keyId !== key.keyId || !key.endorsement || !(await verifyAgentKeyEndorsement(signingPublicKey, claim, key.endorsement))) continue;
        recipients.set(key.keyId, { id: key.keyId, publicKey: await crypto.subtle.importKey("raw", fromBase64Url(key.encryptionPublicKey), { name: "X25519" }, true, []) });
    }

    const updates: KeySyncUpdate[] = [];
    for (const item of sync.items) {
        const context = contextOf(tenantId, item);
        if (!context) continue;
        let envelope = item.envelope;
        try {
            for (const keyId of item.missing) {
                const recipient = recipients.get(keyId);
                if (recipient) envelope = await addReader(envelope, { context, reader: tenantReader(keys), recipient });
            }
        } catch {
            continue; //-- not openable with this key: left as it is
        }
        if (envelope !== item.envelope) updates.push({ kind: item.kind, id: item.id, envelope });
    }

    for (let start = 0; start < updates.length; start += BATCH) {
        await getAPI(AgentKeyApi).applyKeySync({ items: updates.slice(start, start + BATCH) });
    }
};

let running: Promise<void> | undefined;
let again = false;

export const syncKeys = (): Promise<void> => {
    if (running) {
        again = true;
        return running;
    }
    running = (async () => {
        do {
            again = false;
            try {
                await addWraps(unlockedKeys(), unlockedTenantId());
            } catch (error) {
                console.warn("key sync", error);
            }
        } while (again);
    })().finally(() => (running = undefined));
    return running;
};

let soon: ReturnType<typeof setTimeout> | undefined;

//-- after a save: content is sealed to the tenant key first, then widened to its agents
export const requestKeySync = () => {
    clearTimeout(soon);
    soon = setTimeout(() => void syncKeys(), SOON_MS);
};

//-- while the console is open and unlocked; returns the stop function
export const startKeySync = () => {
    void syncKeys();
    const timer = setInterval(() => void syncKeys(), EVERY_MS);
    return () => {
        clearInterval(timer);
        clearTimeout(soon);
    };
};
