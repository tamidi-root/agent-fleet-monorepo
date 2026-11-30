//-- Byte helpers shared by the browser and Node (both have WebCrypto, btoa / atob and TextEncoder).

export type Bytes = Uint8Array<ArrayBuffer>;

//-- WebCrypto key types that work under both the DOM and the Node typings (the backend compiles without the DOM)
export type WebKey = Awaited<ReturnType<typeof crypto.subtle.importKey>>;
export interface WebKeyPair {
    publicKey: WebKey;
    privateKey: WebKey;
}

export const utf8 = (text: string): Bytes => new TextEncoder().encode(text);
export const fromUtf8 = (bytes: Uint8Array) => new TextDecoder().decode(bytes);

export const toBase64Url = (bytes: Uint8Array) => {
    let binary = "";
    for (const byte of bytes) binary += String.fromCharCode(byte);
    return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
};

export const fromBase64Url = (text: string): Bytes => {
    const binary = atob(text.replace(/-/g, "+").replace(/_/g, "/") + "===".slice((text.length + 3) % 4));
    const bytes = new Uint8Array(binary.length);
    for (let index = 0; index < binary.length; index++) bytes[index] = binary.charCodeAt(index);
    return bytes;
};

export const concat = (...parts: Uint8Array[]): Bytes => {
    const out = new Uint8Array(parts.reduce((total, part) => total + part.length, 0));
    let offset = 0;
    for (const part of parts) {
        out.set(part, offset);
        offset += part.length;
    }
    return out;
};

export const randomBytes = (length: number): Bytes => crypto.getRandomValues(new Uint8Array(length));

export const copy = (bytes: Uint8Array | ArrayBuffer): Bytes => new Uint8Array(bytes instanceof ArrayBuffer ? bytes.slice(0) : bytes.slice());

export const sha256 = async (bytes: Bytes) => new Uint8Array(await crypto.subtle.digest("SHA-256", bytes));

export const equalBytes = (left: Uint8Array, right: Uint8Array) => left.length === right.length && left.every((byte, index) => byte === right[index]);
