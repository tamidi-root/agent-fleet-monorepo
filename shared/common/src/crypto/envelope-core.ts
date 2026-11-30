import { Aes256Gcm, CipherSuite, DhkemX25519HkdfSha256, HkdfSha256 } from "@hpke/core";

import { type Bytes, copy, type WebKey, type WebKeyPair, fromBase64Url, fromUtf8, randomBytes, toBase64Url, utf8 } from "./encoding";

//-- No decorators or framework imports here: fleet-host bundles this file on its own (`common/envelope-core`).
//-- One envelope format for everything confidential (design/encryption-plan.md §2):
//--   body = AES-256-GCM(data key, plaintext, aad = context)
//--   wraps = the data key sealed separately to each reader's X25519 public key (HPKE base mode,
//--           DHKEM(X25519, HKDF-SHA256), HKDF-SHA256, AES-256-GCM; aad = context)
//--   sig = the writer's Ed25519 signature over version, context, nonce, body and writer id
//-- The context names what the envelope is (e.g. "<tenant>/project/<id>/goal"). It is never stored: the reader
//-- supplies the context it expects, so ciphertext moved to another object fails to open. Wraps are not signed,
//-- so a reader can be added later without the writer; a wrap of any other key just fails to decrypt the body.

export const ENVELOPE_VERSION = 1;

//-- the stored shape (the DTO classes in ./envelope have the same fields)
export interface EnvelopeWrapData {
    to: string;
    enc: string;
    key: string;
}

export interface EnvelopeData {
    v: number;
    wraps: EnvelopeWrapData[];
    nonce: string;
    body: string;
    by: string;
    sig: string;
}
const WRAP_INFO = utf8("agent-fleet/v1/envelope-wrap");

export class EnvelopeError extends Error {}

export interface EnvelopeRecipient {
    id: string;
    publicKey: WebKey; //-- X25519
}

export interface EnvelopeReader {
    id: string;
    keyPair: WebKeyPair; //-- X25519; the private key may be non-extractable
}

export interface EnvelopeWriter {
    id: string;
    signingKey: WebKey; //-- Ed25519 private
}

//-- The writer's public signing key for a key id, or undefined when that writer isn't trusted.
export type EnvelopeVerifier = (writerId: string) => WebKey | undefined;

const suite = new CipherSuite({ kem: new DhkemX25519HkdfSha256(), kdf: new HkdfSha256(), aead: new Aes256Gcm() });

const signed = (envelope: Pick<EnvelopeData, "v" | "nonce" | "body" | "by">, context: string) => utf8(JSON.stringify([envelope.v, context, envelope.nonce, envelope.body, envelope.by]));

const aesKey = (dataKey: Bytes) => crypto.subtle.importKey("raw", dataKey, "AES-GCM", false, ["encrypt", "decrypt"]);

const wrap = async (dataKey: Bytes, recipient: EnvelopeRecipient, context: string): Promise<EnvelopeWrapData> => {
    const sealed = await suite.seal({ recipientPublicKey: recipient.publicKey, info: WRAP_INFO }, dataKey, utf8(context));
    return { to: recipient.id, enc: toBase64Url(copy(sealed.enc)), key: toBase64Url(copy(sealed.ct)) };
};

const unwrap = async (envelope: EnvelopeData, reader: EnvelopeReader, context: string) => {
    const wrapped = envelope.wraps.find((item) => item.to === reader.id);
    if (!wrapped) throw new EnvelopeError("Not addressed to this key");
    try {
        return copy(await suite.open({ recipientKey: reader.keyPair, enc: fromBase64Url(wrapped.enc), info: WRAP_INFO }, fromBase64Url(wrapped.key), utf8(context)));
    } catch {
        throw new EnvelopeError("The data key can't be unwrapped");
    }
};

export const sealBytes = async (plaintext: Bytes, options: { context: string; recipients: EnvelopeRecipient[]; writer: EnvelopeWriter }): Promise<EnvelopeData> => {
    if (!options.recipients.length) throw new EnvelopeError("No recipients");
    const dataKey = randomBytes(32);
    const nonce = randomBytes(12);
    const body = new Uint8Array(await crypto.subtle.encrypt({ name: "AES-GCM", iv: nonce, additionalData: utf8(options.context) }, await aesKey(dataKey), plaintext));
    const wraps = await Promise.all(options.recipients.map((recipient) => wrap(dataKey, recipient, options.context)));
    const unsigned = { v: ENVELOPE_VERSION, nonce: toBase64Url(nonce), body: toBase64Url(body), by: options.writer.id };
    const sig = new Uint8Array(await crypto.subtle.sign("Ed25519", options.writer.signingKey, signed(unsigned, options.context)));
    return { ...unsigned, wraps, sig: toBase64Url(sig) };
};

export const openBytes = async (envelope: EnvelopeData, options: { context: string; reader: EnvelopeReader; verify: EnvelopeVerifier }): Promise<Bytes> => {
    if (envelope.v !== ENVELOPE_VERSION) throw new EnvelopeError(`Unknown envelope version ${envelope.v}`);
    const writerKey = options.verify(envelope.by);
    if (!writerKey) throw new EnvelopeError("Unknown writer");
    if (!(await crypto.subtle.verify("Ed25519", writerKey, fromBase64Url(envelope.sig), signed(envelope, options.context)))) {
        throw new EnvelopeError("Bad signature");
    }
    const dataKey = await unwrap(envelope, options.reader, options.context);
    try {
        return new Uint8Array(await crypto.subtle.decrypt({ name: "AES-GCM", iv: fromBase64Url(envelope.nonce), additionalData: utf8(options.context) }, await aesKey(dataKey), fromBase64Url(envelope.body)));
    } catch {
        throw new EnvelopeError("The body can't be decrypted");
    }
};

export const sealJson = (value: unknown, options: Parameters<typeof sealBytes>[1]) => sealBytes(utf8(JSON.stringify(value)), options);

export const openJson = async (envelope: EnvelopeData, options: Parameters<typeof openBytes>[1]): Promise<unknown> => JSON.parse(fromUtf8(await openBytes(envelope, options)));

//-- Give another reader access (a new computer's agent key): one more wrap, the body and signature untouched.
export const addReader = async (envelope: EnvelopeData, options: { context: string; reader: EnvelopeReader; recipient: EnvelopeRecipient }): Promise<EnvelopeData> => {
    if (envelope.wraps.some((item) => item.to === options.recipient.id)) return envelope;
    const dataKey = await unwrap(envelope, options.reader, options.context);
    return { ...envelope, wraps: [...envelope.wraps, await wrap(dataKey, options.recipient, options.context)] };
};
