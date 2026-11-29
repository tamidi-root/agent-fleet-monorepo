import { createHash, createPublicKey, type KeyObject, randomBytes, verify } from "crypto";

import { REGISTRATION_TOKEN_PREFIX } from "common";

//-- Registration tokens are high-entropy random strings, so a plain sha256 is enough to store them.
export const hashToken = (token: string) => createHash("sha256").update(token).digest("hex");

export const newRegistrationToken = () => `${REGISTRATION_TOKEN_PREFIX}${randomBytes(16).toString("hex")}`;

export const looksLikeRegistrationToken = (token: string) => new RegExp(`^${REGISTRATION_TOKEN_PREFIX}[0-9a-f]{32}$`).test(token);

//-- an Ed25519 public key, SPKI DER in base64; anything else is refused
export const parsePublicKey = (base64: string): KeyObject | undefined => {
    try {
        const key = createPublicKey({ key: Buffer.from(base64, "base64"), format: "der", type: "spki" });
        return key.asymmetricKeyType === "ed25519" ? key : undefined;
    } catch {
        return undefined;
    }
};

export const verifySignature = (publicKeyBase64: string, message: string, signatureBase64: string) => {
    const key = parsePublicKey(publicKeyBase64);
    if (!key) {
        return false;
    }
    try {
        return verify(null, Buffer.from(message), key, Buffer.from(signatureBase64, "base64"));
    } catch {
        return false;
    }
};

//-- compares the numeric part of two versions (1.2.3, 1.2.3-staging.abc); -1, 0 or 1
export const compareVersions = (a: string, b: string) => {
    const parse = (version: string) => (version.split("-")[0] || "").split(".").map((part) => Number.parseInt(part, 10) || 0);
    const [left, right] = [parse(a), parse(b)];
    for (let i = 0; i < Math.max(left.length, right.length, 3); i++) {
        const diff = (left[i] ?? 0) - (right[i] ?? 0);
        if (diff) return diff < 0 ? -1 : 1;
    }
    return 0;
};
