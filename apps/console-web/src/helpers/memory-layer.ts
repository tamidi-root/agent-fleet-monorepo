import { getAPI } from "@clairejs/client";

import { applyMemoryOpLog, type Bytes, contentContext, emptyMemoryState, fromUtf8, KnowledgeApi, loadMemorySnapshot, openBytes, tenantReader, utf8 } from "common";

import { inBatches, type OpenedMemory, writersOf } from "./agent-memory";
import { unlockedKeys, unlockedTenantId } from "./keys";

//-- A shared memory layer in the tenant owner's browser (docs/shared-memory-plan.md, "The knowledge tab"): the company's
//-- or a project's. Its key is sealed for the company key; its snapshot and ops are encrypted with that key on the agents'
//-- computers (AES-256-GCM, the layer's context bound in). The platform only holds ciphertext.

interface Sealed {
    nonce: string;
    body: string;
}

const isSealed = (value: unknown): value is Sealed =>
    typeof value === "object" && value !== null && "nonce" in value && typeof value.nonce === "string" && "body" in value && typeof value.body === "string";

const fromBase64 = (text: string): Bytes => Uint8Array.from(atob(text), (char) => char.charCodeAt(0));

const decrypt = async (key: CryptoKey, context: string, text: string) => {
    const sealed: unknown = JSON.parse(text);
    if (!isSealed(sealed)) throw new Error("memory layer: not sealed");
    return fromUtf8(new Uint8Array(await crypto.subtle.decrypt({ name: "AES-GCM", iv: fromBase64(sealed.nonce), additionalData: utf8(context) }, key, fromBase64(sealed.body))));
};

export const openMemoryLayer = async (projectId?: string): Promise<OpenedMemory> => {
    const state = emptyMemoryState();
    const layer = await getAPI(KnowledgeApi).memoryLayer(projectId);
    if (!layer?.key || !layer.seq) return { state, unreadable: 0, truncated: false };
    const keys = unlockedKeys();
    const context = contentContext.memoryLayer(unlockedTenantId(), projectId);
    const writers = await writersOf(keys, layer.keys);
    const raw = await openBytes(layer.key, { context, reader: tenantReader(keys), verify: (id) => writers.get(id) });
    const key = await crypto.subtle.importKey("raw", raw, "AES-GCM", false, ["decrypt"]);
    const fetchText = async (url: string) => {
        const response = await fetch(url);
        if (!response.ok) throw new Error(`memory layer: ${response.status}`);
        return await response.text();
    };

    let unreadable = 0;
    if (layer.snapshot) {
        try {
            loadMemorySnapshot(state, JSON.parse(await decrypt(key, `${context}/${layer.snapshot.key}`, await fetchText(layer.snapshot.url))));
        } catch {
            unreadable++;
        }
    }
    //-- fetched in parallel, applied in order
    const bodies = await inBatches(layer.ops, async (op) => {
        try {
            return await decrypt(key, context, await fetchText(op.url));
        } catch {
            return undefined;
        }
    });
    for (const body of bodies) {
        if (body === undefined) unreadable++;
        else applyMemoryOpLog(state, body);
    }
    return { state, unreadable, truncated: layer.truncated };
};
