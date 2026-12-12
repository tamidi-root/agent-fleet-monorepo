import {
    agentKeyClaim,
    type AgentKeyInfo,
    CHAT_FILE_TYPES,
    type EnvelopeRecipient,
    fromBase64Url,
    randomBytes,
    toBase64Url,
    verifyAgentKeyEndorsement,
    type WebKey,
} from "common";

import { unlockedKeys } from "./keys";

//-- What the console's chats share (the chat with one agent, a project's team chat): files encrypted here with a key of
//-- their own, messages in order, and the agents' keys the company key endorsed.

//-- the browser's type, or the extension's when the browser gives none (csv, xlsx on some systems)
const BY_EXTENSION: Record<string, string> = { ...Object.fromEntries(Object.entries(CHAT_FILE_TYPES).map(([type, ext]) => [ext, type])), jpeg: "image/jpeg" };
export const typeOf = (file: File) => (CHAT_FILE_TYPES[file.type] ? file.type : BY_EXTENSION[file.name.split(".").pop()?.toLowerCase() || ""]);

export const encryptFile = async (bytes: ArrayBuffer) => {
    const key = randomBytes(32);
    const nonce = randomBytes(12);
    const aes = await crypto.subtle.importKey("raw", key, "AES-GCM", false, ["encrypt"]);
    return { key, nonce, body: new Uint8Array(await crypto.subtle.encrypt({ name: "AES-GCM", iv: nonce }, aes, bytes)) };
};

//-- messages in the order they were sent; a message read again replaces the one shown
export const merged = <View extends { id: string; createdAt: number }>(shown: View[], page: View[]) => {
    const byId = new Map(shown.map((view) => [view.id, view]));
    for (const view of page) byId.set(view.id, view);
    return [...byId.values()].sort((a, b) => a.createdAt - b.createdAt);
};

//-- older messages are loaded once the log is scrolled this close to its top
export const LOAD_OLDER_PX = 80;

//-- The agents' keys in use that the company key endorsed (checked here): what their messages are verified with, and who
//-- a message is sealed for. The company's own key verifies the people's messages.
export const endorsedKeys = async (keys: AgentKeyInfo[]) => {
    const own = unlockedKeys();
    const signingPublicKey = toBase64Url(new Uint8Array(await crypto.subtle.exportKey("raw", own.signing.publicKey)));
    const verifiers = new Map<string, WebKey>([[own.id, own.signing.publicKey]]);
    const recipients: EnvelopeRecipient[] = [];
    for (const key of keys) {
        const claim = await agentKeyClaim(own.id, key);
        if (claim.keyId !== key.keyId || !key.endorsement || !(await verifyAgentKeyEndorsement(signingPublicKey, claim, key.endorsement))) continue;
        verifiers.set(key.keyId, await crypto.subtle.importKey("raw", fromBase64Url(key.signingPublicKey), { name: "Ed25519" }, true, ["verify"]));
        recipients.push({ id: key.keyId, publicKey: await crypto.subtle.importKey("raw", fromBase64Url(key.encryptionPublicKey), { name: "X25519" }, true, []) });
    }
    return { verifiers, recipients };
};
