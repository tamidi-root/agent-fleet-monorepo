import { Data, Enum, Field } from "@clairejs/core";

import { type Bytes, copy, fromBase64Url, fromUtf8, randomBytes, toBase64Url, utf8, type WebKey, type WebKeyPair } from "./encoding";
import { tenantKeyFingerprint } from "./key-ids";
import type { EnvelopeReader, EnvelopeRecipient, EnvelopeVerifier, EnvelopeWriter } from "./envelope";

//-- The tenant key (design/encryption-plan.md §2): an X25519 pair that opens everything of the company and an Ed25519
//-- pair that signs what the owner writes (and, later, agent keys). Created in the owner's browser at onboarding.
//-- The platform stores only the public halves and "lockers": the private halves encrypted with a key derived from
//-- the passkey's PRF output or from the recovery code, neither of which it ever sees.

export enum KeyLockerKind {
    RECOVERY_CODE = "RECOVERY_CODE",
    PASSKEY = "PASSKEY",
}

@Data()
export class KeyLocker {
    @Field({ isRequired: true, ...Enum(KeyLockerKind) })
    kind!: KeyLockerKind;

    @Field({ description: "Passkey credential id (base64url)", textLength: 1024 })
    credentialId?: string;

    @Field({ isRequired: true, textLength: 32 })
    salt!: string;

    @Field({ isRequired: true, textLength: 32 })
    nonce!: string;

    @Field({ description: "The private keys, encrypted (base64url)", isRequired: true, textLength: 2048 })
    sealed!: string;
}

export interface TenantKeys {
    id: string; //-- the fingerprint, also the key id in envelopes
    encryption: WebKeyPair; //-- X25519
    signing: WebKeyPair; //-- Ed25519
}

//-- The extractable material, only in memory during setup, while unlocking and while adding a passkey.
export interface TenantKeySecret {
    encryptionPrivateKey: string;
    signingPrivateKey: string;
    encryptionPublicKey: string;
    signingPublicKey: string;
}

export interface TenantPublicKeys {
    fingerprint: string;
    encryptionPublicKey: string;
    signingPublicKey: string;
}

export class TenantKeyError extends Error {}

//-- The value the passkey's PRF extension is evaluated on (the same for every passkey of the site).
export const PASSKEY_PRF_INPUT = utf8("agent-fleet/v1/tenant-key-prf");

const exportRaw = async (key: WebKey) => copy(await crypto.subtle.exportKey("raw", key));
const exportPkcs8 = async (key: WebKey) => toBase64Url(copy(await crypto.subtle.exportKey("pkcs8", key)));

const isPair = (value: object): value is WebKeyPair => "privateKey" in value && "publicKey" in value;

export const createTenantKeys = async () => {
    const encryption = await crypto.subtle.generateKey({ name: "X25519" }, true, ["deriveBits"]);
    const signing = await crypto.subtle.generateKey({ name: "Ed25519" }, true, ["sign", "verify"]);
    if (!isPair(encryption) || !isPair(signing)) throw new TenantKeyError("Key generation failed");

    const encryptionPublic = await exportRaw(encryption.publicKey);
    const signingPublic = await exportRaw(signing.publicKey);
    const secret: TenantKeySecret = {
        encryptionPrivateKey: await exportPkcs8(encryption.privateKey),
        signingPrivateKey: await exportPkcs8(signing.privateKey),
        encryptionPublicKey: toBase64Url(encryptionPublic),
        signingPublicKey: toBase64Url(signingPublic),
    };
    const publicKeys: TenantPublicKeys = {
        fingerprint: await tenantKeyFingerprint(encryptionPublic, signingPublic),
        encryptionPublicKey: secret.encryptionPublicKey,
        signingPublicKey: secret.signingPublicKey,
    };
    return { publicKeys, secret, keys: await importTenantKeys(secret, publicKeys.fingerprint) };
};

//-- Private halves are imported non-extractable: usable by this page, never readable back out.
const importTenantKeys = async (secret: TenantKeySecret, fingerprint: string): Promise<TenantKeys> => {
    const encryptionPublic = fromBase64Url(secret.encryptionPublicKey);
    const signingPublic = fromBase64Url(secret.signingPublicKey);
    if ((await tenantKeyFingerprint(encryptionPublic, signingPublic)) !== fingerprint) throw new TenantKeyError("The key doesn't match this company");

    return {
        id: fingerprint,
        encryption: {
            publicKey: await crypto.subtle.importKey("raw", encryptionPublic, { name: "X25519" }, true, []),
            privateKey: await crypto.subtle.importKey("pkcs8", fromBase64Url(secret.encryptionPrivateKey), { name: "X25519" }, false, ["deriveBits"]),
        },
        signing: {
            publicKey: await crypto.subtle.importKey("raw", signingPublic, { name: "Ed25519" }, true, ["verify"]),
            privateKey: await crypto.subtle.importKey("pkcs8", fromBase64Url(secret.signingPrivateKey), { name: "Ed25519" }, false, ["sign"]),
        },
    };
};

const lockerKey = async (kind: KeyLockerKind, unlockSecret: Bytes, salt: Bytes) =>
    crypto.subtle.deriveKey(
        { name: "HKDF", hash: "SHA-256", salt, info: utf8(`agent-fleet/v1/key-locker/${kind}`) },
        await crypto.subtle.importKey("raw", unlockSecret, "HKDF", false, ["deriveKey"]),
        { name: "AES-GCM", length: 256 },
        false,
        ["encrypt", "decrypt"],
    );

const lockerAad = (tenantId: string, fingerprint: string) => utf8(`agent-fleet/v1/key-locker/${tenantId}/${fingerprint}`);

export const lockTenantKeys = async (
    secret: TenantKeySecret,
    options: { kind: KeyLockerKind; unlockSecret: Bytes; credentialId?: string; tenantId: string; fingerprint: string },
): Promise<KeyLocker> => {
    const salt = randomBytes(16);
    const nonce = randomBytes(12);
    const key = await lockerKey(options.kind, options.unlockSecret, salt);
    const sealed = await crypto.subtle.encrypt({ name: "AES-GCM", iv: nonce, additionalData: lockerAad(options.tenantId, options.fingerprint) }, key, utf8(JSON.stringify(secret)));
    return {
        kind: options.kind,
        ...(options.credentialId ? { credentialId: options.credentialId } : {}),
        salt: toBase64Url(salt),
        nonce: toBase64Url(nonce),
        sealed: toBase64Url(copy(sealed)),
    };
};

//-- The private material in a locker (to lock it again for a new passkey). Checks it is this company's key.
export const openTenantKeyLocker = async (locker: KeyLocker, options: { unlockSecret: Bytes; tenantId: string; fingerprint: string }): Promise<TenantKeySecret> => {
    let plain: ArrayBuffer;
    try {
        const key = await lockerKey(locker.kind, options.unlockSecret, fromBase64Url(locker.salt));
        plain = await crypto.subtle.decrypt({ name: "AES-GCM", iv: fromBase64Url(locker.nonce), additionalData: lockerAad(options.tenantId, options.fingerprint) }, key, fromBase64Url(locker.sealed));
    } catch {
        throw new TenantKeyError("Wrong recovery code or passkey");
    }
    const secret: TenantKeySecret = JSON.parse(fromUtf8(new Uint8Array(plain)));
    if ((await tenantKeyFingerprint(fromBase64Url(secret.encryptionPublicKey), fromBase64Url(secret.signingPublicKey))) !== options.fingerprint) {
        throw new TenantKeyError("The key doesn't match this company");
    }
    return secret;
};

export const unlockTenantKeys = async (locker: KeyLocker, options: { unlockSecret: Bytes; tenantId: string; fingerprint: string }) =>
    importTenantKeys(await openTenantKeyLocker(locker, options), options.fingerprint);

//-- How the console uses the tenant key with envelopes: it is the only reader, writer and trusted signer for now.
export const tenantRecipient = (keys: TenantKeys): EnvelopeRecipient => ({ id: keys.id, publicKey: keys.encryption.publicKey });
export const tenantReader = (keys: TenantKeys): EnvelopeReader => ({ id: keys.id, keyPair: keys.encryption });
export const tenantWriter = (keys: TenantKeys): EnvelopeWriter => ({ id: keys.id, signingKey: keys.signing.privateKey });
export const tenantVerifier = (keys: TenantKeys): EnvelopeVerifier => (writerId) => (writerId === keys.id ? keys.signing.publicKey : undefined);

//-- Recovery code: 160 random bits in Crockford base32, 8 groups of 4 ("7K2M-…"). It is random, never chosen, so the
//-- platform can't guess it offline against the locker it stores.
const BASE32 = "0123456789ABCDEFGHJKMNPQRSTVWXYZ";
const RECOVERY_BYTES = 20;

export const newRecoveryCode = () => {
    let bits = 0;
    let value = 0;
    let out = "";
    for (const byte of randomBytes(RECOVERY_BYTES)) {
        value = (value << 8) | byte;
        bits += 8;
        while (bits >= 5) {
            out += BASE32[(value >>> (bits - 5)) & 31];
            bits -= 5;
        }
    }
    return out.match(/.{4}/g)!.join("-");
};

//-- The code's bytes, or undefined when it isn't a recovery code. Case, spaces and dashes don't matter; O, I and L
//-- read as 0, 1 and 1.
export const recoveryCodeBytes = (code: string): Bytes | undefined => {
    const text = code.toUpperCase().replace(/[\s-]/g, "").replace(/O/g, "0").replace(/[IL]/g, "1");
    if (text.length !== (RECOVERY_BYTES * 8) / 5) return undefined;
    const out = new Uint8Array(RECOVERY_BYTES);
    let bits = 0;
    let value = 0;
    let index = 0;
    for (const char of text) {
        const digit = BASE32.indexOf(char);
        if (digit < 0) return undefined;
        value = ((value << 5) | digit) & 0xffff;
        bits += 5;
        if (bits >= 8) {
            out[index++] = (value >>> (bits - 8)) & 255;
            bits -= 8;
        }
    }
    return out;
};
