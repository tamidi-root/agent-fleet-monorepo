import { getAPI } from "@clairejs/client";

import {
    addReader,
    AgentKeyApi,
    agentKeyClaim,
    agentKeyId,
    agentPrivateKeyContext,
    type AgentPrivateKeys,
    AgentKeyStatus,
    checkComputerKeyProof,
    type ComputerKeyInfo,
    computerRecipientId,
    contentContext,
    endorseAgentKey,
    endorseComputerKey,
    type EnvelopeRecipient,
    fromBase64Url,
    type KeySyncItem,
    KeySyncKind,
    knowledgeContext,
    RealtimeEventType,
    type KeySyncUpdate,
    sealJson,
    type TenantKeys,
    tenantReader,
    tenantWriter,
    toBase64Url,
    verifyAgentKeyEndorsement,
    verifyComputerKeyEndorsement,
} from "common";

import { handOverMemory } from "./agent-memory";
import { onRealtime } from "./realtime";
import { isUnlocked, openContent, unlockedKeys, unlockedTenantId } from "./keys";

//-- Key sync (design/encryption-plan.md §4), run by the owner's browser while the console is open and unlocked: adds
//-- wraps so each envelope can be read by the agent keys that should read it (the platform lists what is missing).
//-- Only keys endorsed by this browser's own tenant key are ever wrapped to, and this browser endorses only keys it
//-- made itself (agent keys at Give computer) or proved with a secret it made (computer keys, design §10): a key the
//-- platform made itself can't get a reader. New content is sealed to the tenant key and widened here a moment later.
//-- An agent's memory (sealed objects in storage, not records) is handed over to a new computer's key here too.

const SOON_MS = 1_500;
const BATCH = 100;

const contextOf = (tenantId: string, item: KeySyncItem) => {
    switch (item.kind) {
        case KeySyncKind.PROJECT_GOAL:
            return item.projectId && contentContext.projectGoal(tenantId, item.projectId);
        case KeySyncKind.KNOWLEDGE:
            //-- a project's, or the company's (no project)
            return item.knowledgeKind && knowledgeContext(tenantId, item.projectId, item.knowledgeKind);
        case KeySyncKind.CONNECTOR:
            return item.connectorRef && contentContext.connector(tenantId, item.connectorRef, "details");
        case KeySyncKind.CONNECTOR_SECRET:
            return item.connectorRef && contentContext.connector(tenantId, item.connectorRef, "secret");
        case KeySyncKind.CONNECTOR_CLIENT:
            return item.connectorRef && contentContext.connector(tenantId, item.connectorRef, "client");
        case KeySyncKind.CONNECTOR_REFRESH:
            return item.connectorRef && contentContext.connector(tenantId, item.connectorRef, "refresh");
        case KeySyncKind.PROJECT_CONNECTOR:
            //-- settings moved from a project channel stay sealed under the channel's context until they are saved again
            if (item.legacyChannel) return item.projectId && item.channelType && contentContext.channel(tenantId, item.projectId, item.channelType);
            return item.projectId && item.connectorRef && contentContext.projectConnector(tenantId, item.projectId, item.connectorRef);
        case KeySyncKind.AI_PROVIDER:
            return item.providerType && contentContext.aiProvider(tenantId, item.providerType);
        case KeySyncKind.SKILL:
            return item.skillId && item.skillVersion && contentContext.skill(tenantId, item.skillId, item.skillVersion);
        case KeySyncKind.AGENT_CHANNEL:
            return item.agentId && item.agentChannelRef && contentContext.agentChannel(tenantId, item.agentId, item.agentChannelRef);
        case KeySyncKind.AGENT_CHANNEL_ACCESS:
            return item.agentId && item.agentChannelRef && contentContext.agentChannelAccess(tenantId, item.agentId, item.agentChannelRef);
        case KeySyncKind.MEMORY_LAYER:
            //-- a shared memory layer's key: the company's (no project) or a project's
            return contentContext.memoryLayer(tenantId, item.projectId);
        case KeySyncKind.GIT_KEY:
            return item.agentId && item.gitKeyRef && contentContext.agentGitKey(tenantId, item.agentId, item.gitKeyRef);
        case KeySyncKind.PROJECT_ENVIRONMENT:
            return item.projectId && item.environmentName && contentContext.projectEnvironment(tenantId, item.projectId, item.environmentName);
    }
};

const signingPublicKeyOf = async (keys: TenantKeys) => toBase64Url(new Uint8Array(await crypto.subtle.exportKey("raw", keys.signing.publicKey)));

//-- the registration secret this browser put in a computer's command, as bytes (it was sealed for the tenant key)
const secretOf = async (tenantId: string, computer: ComputerKeyInfo) => {
    if (!computer.keySecret) return undefined;
    const value = await openContent(computer.keySecret, contentContext.computerSecret(tenantId, computer.computerId));
    const hex = value && typeof value === "object" && "secret" in value && typeof value.secret === "string" ? value.secret : "";
    return /^[0-9a-f]{64}$/.test(hex) ? new Uint8Array(hex.match(/../g)!.map((byte) => parseInt(byte, 16))) : undefined;
};

//-- A newly registered computer: its key is pinned once its proof checks out with the secret from its command (the
//-- platform can't make a proof for a key of its own). A computer whose proof fails is left unpinned: no agent key is
//-- ever sealed to it.
const pinComputers = async (keys: TenantKeys, tenantId: string, computers: ComputerKeyInfo[]) => {
    for (const computer of computers) {
        if (!computer.encryptionPublicKey || !computer.encryptionKeyProof || computer.encryptionKeyEndorsement) continue;
        const secret = await secretOf(tenantId, computer).catch(() => undefined);
        if (!secret) continue;
        if (!(await checkComputerKeyProof(secret, computer.computerId, computer.encryptionPublicKey, computer.encryptionKeyProof))) {
            console.warn(`computer ${computer.name}: its key's proof doesn't match the secret in its registration command; it isn't trusted`);
            continue;
        }
        const endorsement = await endorseComputerKey(keys.signing.privateKey, { tenantFingerprint: keys.id, computerId: computer.computerId, encryptionPublicKey: computer.encryptionPublicKey });
        await getAPI(AgentKeyApi).pinComputerKey(computer.computerId, { endorsement });
        computer.encryptionKeyEndorsement = endorsement;
    }
};

const exportRaw = async (key: CryptoKey) => toBase64Url(new Uint8Array(await crypto.subtle.exportKey("raw", key)));
const exportPkcs8 = async (key: CryptoKey) => toBase64Url(new Uint8Array(await crypto.subtle.exportKey("pkcs8", key)));
const isPair = (value: CryptoKey | CryptoKeyPair): value is CryptoKeyPair => "privateKey" in value;

//-- Give computer, finished here: each agent on a pinned computer without a key gets one, made in this browser,
//-- endorsed by the tenant key, its private halves sealed to that computer's key only.
const makeAgentKeys = async (keys: TenantKeys, computers: ComputerKeyInfo[]) => {
    const signingPublicKey = await signingPublicKeyOf(keys);
    const listed = (await getAPI(AgentKeyApi).listKeys())?.keys || [];
    for (const computer of computers) {
        const { agentId, computerId, encryptionPublicKey, encryptionKeyEndorsement } = computer;
        if (!agentId || !encryptionPublicKey || !encryptionKeyEndorsement) continue;
        if (listed.some((key) => key.agentId === agentId && key.computerId === computerId && key.status === AgentKeyStatus.ACTIVE)) continue;
        //-- the pin is checked against this browser's own key, never taken from the platform
        if (!(await verifyComputerKeyEndorsement(signingPublicKey, { tenantFingerprint: keys.id, computerId, encryptionPublicKey }, encryptionKeyEndorsement))) continue;

        const encryption = await crypto.subtle.generateKey({ name: "X25519" }, true, ["deriveBits"]);
        const signing = await crypto.subtle.generateKey({ name: "Ed25519" }, true, ["sign", "verify"]);
        if (!isPair(encryption) || !isPair(signing)) continue;
        const publicHalves = { encryptionPublicKey: await exportRaw(encryption.publicKey), signingPublicKey: await exportRaw(signing.publicKey) };
        const keyId = await agentKeyId(fromBase64Url(publicHalves.encryptionPublicKey), fromBase64Url(publicHalves.signingPublicKey));
        const endorsement = await endorseAgentKey(keys.signing.privateKey, { tenantFingerprint: keys.id, agentId, computerId, keyId });
        const privateHalves: AgentPrivateKeys = { encryptionPrivateKey: await exportPkcs8(encryption.privateKey), signingPrivateKey: await exportPkcs8(signing.privateKey) };
        const sealedPrivate = await sealJson(privateHalves, {
            context: agentPrivateKeyContext(keys.id, agentId, computerId, keyId),
            recipients: [{ id: computerRecipientId(computerId), publicKey: await crypto.subtle.importKey("raw", fromBase64Url(encryptionPublicKey), { name: "X25519" }, true, []) }],
            writer: tenantWriter(keys),
        });
        await getAPI(AgentKeyApi).createKey({ agentId, computerId, ...publicHalves, endorsement, sealedPrivate });
    }
};

const prepareKeys = async (keys: TenantKeys, tenantId: string) => {
    const computers = (await getAPI(AgentKeyApi).computerKeys())?.computers || [];
    await pinComputers(keys, tenantId, computers);
    await makeAgentKeys(keys, computers);
};

const addWraps = async (keys: TenantKeys, tenantId: string) => {
    const sync = await getAPI(AgentKeyApi).getKeySync();
    if (!sync || (!sync.items.length && !sync.memory?.length)) return;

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
        if (envelope !== item.envelope) updates.push({ kind: item.kind, id: item.id, environmentName: item.environmentName, envelope });
    }

    for (let start = 0; start < updates.length; start += BATCH) {
        await getAPI(AgentKeyApi).applyKeySync({ items: updates.slice(start, start + BATCH) });
    }

    //-- an agent on a new computer: its memory, sealed for its earlier key, re-sealed for the new one
    for (const item of sync.memory || []) {
        const recipient = recipients.get(item.keyId);
        if (!recipient) continue;
        try {
            await handOverMemory(keys, tenantId, item.agentId, recipient);
        } catch (error) {
            console.warn(`memory hand-over for agent ${item.agentId}`, error);
        }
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
            //-- an event can arrive after the key was locked again: nothing to do then
            if (!isUnlocked()) break;
            try {
                await prepareKeys(unlockedKeys(), unlockedTenantId());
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

//-- while the console is open and unlocked: once now, then when the platform says there's something for this browser
//-- (a computer registered, a computer given, a new agent key, new readers to add, memory to hand over) and after the
//-- live events reconnect; no polling. Returns the stop function.
export const startKeySync = () => {
    void syncKeys();
    const stop = onRealtime([RealtimeEventType.KEY_SYNC], () => void syncKeys());
    return () => {
        stop();
        clearTimeout(soon);
    };
};
