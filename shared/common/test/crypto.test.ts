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

describe("agent key pairing codes", () => {
    it("are 12 base32 characters in 3 groups, stable per key, different across keys, typo-tolerant", async () => {
        const { agentKeyPairingCode, normalizePairingCode } = await import("../src");
        const code = await agentKeyPairingCode("key-1");
        expect(code).toMatch(/^[0-9A-HJKMNP-TV-Z]{4}-[0-9A-HJKMNP-TV-Z]{4}-[0-9A-HJKMNP-TV-Z]{4}$/);
        expect(await agentKeyPairingCode("key-1")).toBe(code);
        expect(await agentKeyPairingCode("key-2")).not.toBe(code);
        expect(normalizePairingCode(` ${code.toLowerCase().replace(/-/g, " ")} `)).toBe(code);
        expect(normalizePairingCode(code.replace(/0/g, "O"))).toBe(code);
        expect(normalizePairingCode("ABC")).toBeUndefined();
    });
});
