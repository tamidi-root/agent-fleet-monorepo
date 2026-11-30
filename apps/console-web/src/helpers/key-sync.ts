import { getAPI } from "@clairejs/client";

import {
    addReader,
    AgentKeyApi,
    agentKeyClaim,
    AgentKeyStatus,
    contentContext,
    endorseAgentKey,
    type EnvelopeRecipient,
    fromBase64Url,
    type KeySyncItem,
    KeySyncKind,
    type KeySyncUpdate,
    type TenantKeys,
    tenantReader,
    toBase64Url,
    verifyAgentKeyEndorsement,
} from "common";

import { unlockedKeys, unlockedTenantId } from "./keys";

//-- Key sync (design/encryption-plan.md §4), run by the owner's browser while the console is open and unlocked:
//--   1. endorse the agent keys fleet-host made at Give computer (giving the computer is the approval);
//--   2. add wraps so each envelope can be read by the agent keys that should read it (the platform lists what is
//--      missing). Only keys endorsed by this browser's own tenant key are ever wrapped to, so the platform can't
//--      slip in a key of its own. New content is sealed to the tenant key and widened here a moment later.

const EVERY_MS = 20_000;
const SOON_MS = 1_500;
const BATCH = 100;

const contextOf = (tenantId: string, item: KeySyncItem) => {
    switch (item.kind) {
        case KeySyncKind.PROJECT_GOAL:
            return item.projectId && contentContext.projectGoal(tenantId, item.projectId);
        case KeySyncKind.KNOWLEDGE:
            return item.projectId && item.knowledgeKind && contentContext.knowledge(tenantId, item.projectId, item.knowledgeKind);
        case KeySyncKind.CHANNEL:
            return item.projectId && item.channelType && contentContext.channel(tenantId, item.projectId, item.channelType);
        case KeySyncKind.AI_PROVIDER:
            return item.providerType && contentContext.aiProvider(tenantId, item.providerType);
        case KeySyncKind.AGENT_MAILBOX:
            return item.agentEmail && contentContext.agentMailbox(tenantId, item.agentEmail);
    }
};

const signingPublicKeyOf = async (keys: TenantKeys) => toBase64Url(new Uint8Array(await crypto.subtle.exportKey("raw", keys.signing.publicKey)));

const endorsePending = async (keys: TenantKeys) => {
    const listed = (await getAPI(AgentKeyApi).listKeys())?.keys || [];
    for (const key of listed.filter((item) => item.status === AgentKeyStatus.PENDING)) {
        const claim = await agentKeyClaim(keys.id, key);
        if (claim.keyId !== key.keyId) continue; //-- the listed id doesn't match the key: never endorsed
        await getAPI(AgentKeyApi).endorse(key.id, { endorsement: await endorseAgentKey(keys.signing.privateKey, claim) });
    }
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
                const keys = unlockedKeys();
                await endorsePending(keys);
                await addWraps(keys, unlockedTenantId());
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
