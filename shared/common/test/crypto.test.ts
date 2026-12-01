import { describe, expect, it } from "vitest";

import {
    addReader,
    createTenantKeys,
    type Envelope,
    KeyLockerKind,
    lockTenantKeys,
    newRecoveryCode,
    openJson,
    recoveryCodeBytes,
    sealJson,
    tenantReader,
    tenantRecipient,
    tenantVerifier,
    tenantWriter,
    unlockTenantKeys,
    utf8,
} from "../src";

const CONTEXT = "tenant-1/project/p-1/goal";

const sealed = async () => {
    const tenant = await createTenantKeys();
    const envelope = await sealJson({ goal: "Ship checkout v2" }, { context: CONTEXT, recipients: [tenantRecipient(tenant.keys)], writer: tenantWriter(tenant.keys) });
    return { tenant, envelope };
};

const open = (envelope: Envelope, keys: Awaited<ReturnType<typeof createTenantKeys>>["keys"], context = CONTEXT) =>
    openJson(envelope, { context, reader: tenantReader(keys), verify: tenantVerifier(keys) });

describe("envelopes", () => {
    it("round-trips for the tenant key, with nothing readable in the envelope", async () => {
        const { tenant, envelope } = await sealed();
        expect(await open(envelope, tenant.keys)).toEqual({ goal: "Ship checkout v2" });
        expect(JSON.stringify(envelope)).not.toContain("checkout");
        expect(envelope.wraps).toHaveLength(1);
        expect(envelope.wraps[0].to).toBe(tenant.keys.id);
    });

    it("refuses another context, a changed body, a forged writer and another tenant's key", async () => {
        const { tenant, envelope } = await sealed();
        await expect(open(envelope, tenant.keys, "tenant-1/project/p-2/goal")).rejects.toThrow("Bad signature");

        const body = envelope.body.slice(0, -2) + (envelope.body.endsWith("AA") ? "BA" : "AA");
        await expect(open({ ...envelope, body }, tenant.keys)).rejects.toThrow("Bad signature");

        //-- the platform has the public key, so it can encrypt to it, but it can't sign as the owner
        const platform = await createTenantKeys();
        const forged = await sealJson({ goal: "evil" }, { context: CONTEXT, recipients: [tenantRecipient(tenant.keys)], writer: { id: tenant.keys.id, signingKey: platform.keys.signing.privateKey } });
        await expect(open(forged, tenant.keys)).rejects.toThrow("Bad signature");

        await expect(open(envelope, platform.keys)).rejects.toThrow("Unknown writer");
    });

    it("adds a reader without touching the body or the signature", async () => {
        const { tenant, envelope } = await sealed();
        const agent = await createTenantKeys();
        const widened = await addReader(envelope, { context: CONTEXT, reader: tenantReader(tenant.keys), recipient: tenantRecipient(agent.keys) });
        expect(widened.body).toBe(envelope.body);
        expect(widened.sig).toBe(envelope.sig);
        expect(await openJson(widened, { context: CONTEXT, reader: tenantReader(agent.keys), verify: tenantVerifier(tenant.keys) })).toEqual({ goal: "Ship checkout v2" });
    });
});

describe("tenant key lockers", () => {
    it("unlocks with the recovery code, not with another one or for another company", async () => {
        const tenant = await createTenantKeys();
        const code = newRecoveryCode();
        const options = { tenantId: "tenant-1", fingerprint: tenant.publicKeys.fingerprint };
        const locker = await lockTenantKeys(tenant.secret, { kind: KeyLockerKind.RECOVERY_CODE, unlockSecret: recoveryCodeBytes(code)!, ...options });
        expect(locker.sealed).not.toContain(tenant.secret.encryptionPrivateKey.slice(0, 12));

        const keys = await unlockTenantKeys(locker, { unlockSecret: recoveryCodeBytes(code.toLowerCase().replace(/-/g, " "))!, ...options });
        expect(keys.id).toBe(tenant.keys.id);
        expect(keys.encryption.privateKey.extractable).toBe(false);
        expect(keys.signing.privateKey.extractable).toBe(false);

        //-- what the reopened key opens what the original sealed
        const envelope = await sealJson("hello", { context: CONTEXT, recipients: [tenantRecipient(tenant.keys)], writer: tenantWriter(tenant.keys) });
        expect(await open(envelope, keys)).toBe("hello");

        await expect(unlockTenantKeys(locker, { unlockSecret: recoveryCodeBytes(newRecoveryCode())!, ...options })).rejects.toThrow("Wrong recovery code");
        await expect(unlockTenantKeys(locker, { unlockSecret: recoveryCodeBytes(code)!, tenantId: "tenant-2", fingerprint: options.fingerprint })).rejects.toThrow("Wrong recovery code");
    });

    it("unlocks with a passkey's PRF output", async () => {
        const tenant = await createTenantKeys();
        const prf = crypto.getRandomValues(new Uint8Array(32));
        const options = { tenantId: "tenant-1", fingerprint: tenant.publicKeys.fingerprint };
        const locker = await lockTenantKeys(tenant.secret, { kind: KeyLockerKind.PASSKEY, credentialId: "cred-1", unlockSecret: prf, ...options });
        expect(locker.credentialId).toBe("cred-1");
        expect((await unlockTenantKeys(locker, { unlockSecret: prf, ...options })).id).toBe(tenant.keys.id);
        await expect(unlockTenantKeys(locker, { unlockSecret: utf8("x".repeat(32)), ...options })).rejects.toThrow();
    });

    it("recovery codes: 32 base32 characters in 8 groups, typo-tolerant, 160 bits", () => {
        const code = newRecoveryCode();
        expect(code).toMatch(/^([0-9A-HJKMNP-TV-Z]{4}-){7}[0-9A-HJKMNP-TV-Z]{4}$/);
        expect(recoveryCodeBytes(code)).toHaveLength(20);
        expect(recoveryCodeBytes(code.replace(/0/g, "O"))).toEqual(recoveryCodeBytes(code));
        expect(recoveryCodeBytes("too-short")).toBeUndefined();
        expect(recoveryCodeBytes(code.slice(0, -1) + "U")).toBeUndefined();
        expect(new Set(Array.from({ length: 50 }, newRecoveryCode)).size).toBe(50);
    });
});

describe("computer keys", () => {
    it("the registration secret proves a computer key: the platform can't prove a key of its own", async () => {
        const { checkComputerKeyProof, computerKeyProof } = await import("../src");
        const secret = crypto.getRandomValues(new Uint8Array(32));
        const proof = await computerKeyProof(secret, "c1", "key-a");
        expect(await checkComputerKeyProof(secret, "c1", "key-a", proof)).toBe(true);
        expect(await checkComputerKeyProof(secret, "c1", "key-b", proof)).toBe(false);
        expect(await checkComputerKeyProof(secret, "c2", "key-a", proof)).toBe(false);
        expect(await checkComputerKeyProof(crypto.getRandomValues(new Uint8Array(32)), "c1", "key-a", proof)).toBe(false);
        expect(await checkComputerKeyProof(secret, "c1", "key-a", "not-base64-!")).toBe(false);
    });

    it("the tenant key pins a computer key; the endorsement is bound to the computer and the key", async () => {
        const { endorseComputerKey, toBase64Url, verifyComputerKeyEndorsement } = await import("../src");
        const { keys } = await createTenantKeys();
        const claim = { tenantFingerprint: keys.id, computerId: "c1", encryptionPublicKey: "key-a" };
        const endorsement = await endorseComputerKey(keys.signing.privateKey, claim);
        const signingPublic = toBase64Url(new Uint8Array(await crypto.subtle.exportKey("raw", keys.signing.publicKey)));
        expect(await verifyComputerKeyEndorsement(signingPublic, claim, endorsement)).toBe(true);
        expect(await verifyComputerKeyEndorsement(signingPublic, { ...claim, encryptionPublicKey: "key-b" }, endorsement)).toBe(false);
        expect(await verifyComputerKeyEndorsement(signingPublic, { ...claim, computerId: "c2" }, endorsement)).toBe(false);
    });
});
