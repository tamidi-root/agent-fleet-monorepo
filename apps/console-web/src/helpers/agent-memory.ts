import { getAPI } from "@clairejs/client";

import {
    AgentApi,
    type AgentKeyInfo,
    agentKeyClaim,
    applyMemoryOpLog,
    contentContext,
    emptyMemoryState,
    type EnvelopeData,
    type EnvelopeRecipient,
    fromBase64Url,
    fromUtf8,
    loadMemorySnapshot,
    type MemoryManifest,
    type MemoryState,
    openBytes,
    sealBytes,
    type TenantKeys,
    tenantReader,
    tenantRecipient,
    tenantWriter,
    toBase64Url,
    verifyAgentKeyEndorsement,
    type WebKey,
} from "common";

//-- An agent's memory in the owner's browser (design/encryption-plan.md §3–§4): its sealed objects are fetched with
//-- short-lived links and opened here with the company key; the platform never sees their content. Used by the memory
//-- graph and by the hand-over of an agent's memory to the key of its next computer.

const PARALLEL = 6;

const isEnvelope = (value: unknown): value is EnvelopeData =>
    typeof value === "object" && value !== null && "wraps" in value && Array.isArray(value.wraps) && "body" in value && typeof value.body === "string" && "sig" in value;

//-- the writers memory is checked against: the company key, and the agent's keys this company key endorsed (its earlier
//-- computers' keys too: they wrote what came before)
export const writersOf = async (keys: TenantKeys, agentKeys: AgentKeyInfo[]) => {
    const signingPublicKey = toBase64Url(new Uint8Array(await crypto.subtle.exportKey("raw", keys.signing.publicKey)));
    const verifiers = new Map<string, WebKey>([[keys.id, keys.signing.publicKey]]);
    for (const key of agentKeys) {
        const claim = await agentKeyClaim(keys.id, key);
        if (claim.keyId !== key.keyId || !key.endorsement || !(await verifyAgentKeyEndorsement(signingPublicKey, claim, key.endorsement))) continue;
        verifiers.set(key.keyId, await crypto.subtle.importKey("raw", fromBase64Url(key.signingPublicKey), { name: "Ed25519" }, true, ["verify"]));
    }
    return verifiers;
};

const fetchEnvelope = async (url: string): Promise<EnvelopeData> => {
    const response = await fetch(url);
    if (!response.ok) throw new Error(`memory object: ${response.status}`);
    const value: unknown = await response.json();
    if (!isEnvelope(value)) throw new Error("memory object: not an envelope");
    return value;
};

//-- runs `work` over the items, a few at a time
export const inBatches = async <T, R>(items: T[], work: (item: T) => Promise<R>): Promise<R[]> => {
    const out: R[] = [];
    for (let start = 0; start < items.length; start += PARALLEL) {
        out.push(...(await Promise.all(items.slice(start, start + PARALLEL).map(work))));
    }
    return out;
};

export interface OpenedMemory {
    state: MemoryState;
    manifest?: MemoryManifest;
    //-- objects that couldn't be opened (missing, or not sealed for the company key)
    unreadable: number;
    //-- more op logs than the platform listed
    truncated: boolean;
}

//-- the latest state: the snapshot, then the op logs after it
export const openAgentMemory = async (keys: TenantKeys, tenantId: string, agentId: string): Promise<OpenedMemory> => {
    const objects = await getAPI(AgentApi).memoryObjects(agentId);
    const state = emptyMemoryState();
    if (!objects) return { state, unreadable: 0, truncated: false };
    const writers = await writersOf(keys, objects.keys);
    const open = async (key: string, url: string) => {
        try {
            const envelope = await fetchEnvelope(url);
            return fromUtf8(await openBytes(envelope, { context: contentContext.memory(tenantId, agentId, key), reader: tenantReader(keys), verify: (id) => writers.get(id) }));
        } catch {
            return undefined;
        }
    };

    let unreadable = 0;
    if (objects.snapshot) {
        const body = await open(objects.snapshot.key, objects.snapshot.url);
        if (body === undefined) unreadable++;
        else loadMemorySnapshot(state, JSON.parse(body));
    }
    //-- fetched in parallel, applied in order
    const logs = await inBatches(objects.ops, (item) => open(item.key, item.url));
    for (const body of logs) {
        if (body === undefined) unreadable++;
        else applyMemoryOpLog(state, body);
    }
    return { state, ...(objects.manifest && { manifest: objects.manifest }), unreadable, truncated: objects.truncated };
};

//-- Give computer, for memory: every object of the agent's latest memory that its new key can't open is re-sealed for the
//-- company key and that key (signed by the company key, which the agent's key socket always trusts), under the same
//-- name. Then the platform is told, and the agent's restore goes on. An object this browser can't open either is
//-- damaged: it is left as it is (the agent skips it once the hand-over is done).
export const handOverMemory = async (keys: TenantKeys, tenantId: string, agentId: string, recipient: EnvelopeRecipient) => {
    const objects = await getAPI(AgentApi).memoryObjects(agentId);
    if (!objects) return;
    const writers = await writersOf(keys, objects.keys);
    const all = [...(objects.snapshot ? [objects.snapshot] : []), ...objects.ops];
    const resealed = (
        await inBatches(all, async (item) => {
            const envelope = await fetchEnvelope(item.url);
            if (envelope.wraps.some((wrap) => wrap.to === recipient.id)) return undefined;
            const context = contentContext.memory(tenantId, agentId, item.key);
            const plaintext = await openBytes(envelope, { context, reader: tenantReader(keys), verify: (id) => writers.get(id) }).catch(() => undefined);
            if (!plaintext) {
                console.warn(`memory hand-over: ${item.key} doesn't open with the company key; left as it is`);
                return undefined;
            }
            return { key: item.key, envelope: await sealBytes(plaintext, { context, recipients: [tenantRecipient(keys), recipient], writer: tenantWriter(keys) }) };
        })
    ).filter((item) => item !== undefined);

    if (resealed.length) {
        const links = (await getAPI(AgentApi).memoryUploadUrls(agentId, { keys: resealed.map((item) => item.key) }))?.items || [];
        await inBatches(resealed, async (item) => {
            const link = links.find((candidate) => candidate.key === item.key);
            if (!link) throw new Error(`no link for ${item.key}`);
            const response = await fetch(link.url, { method: "PUT", body: JSON.stringify(item.envelope), headers: { "content-type": "application/octet-stream" } });
            if (!response.ok) throw new Error(`memory object ${item.key}: ${response.status}`);
        });
    }
    await getAPI(AgentApi).memoryHandedOver(agentId, { keyId: recipient.id });
};
