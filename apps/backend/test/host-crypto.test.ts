import { generateKeyPairSync, sign } from "crypto";
import { describe, expect, it } from "vitest";

import { HOST_SESSION_MESSAGE } from "common";

import { compareVersions, hashToken, looksLikeRegistrationToken, newRegistrationToken, parsePublicKey, verifySignature } from "../src/helpers/host-crypto";
import { activeDays, monthOf, periodDays } from "../src/services/admin-billing";

describe("registration tokens", () => {
    it("are flreg_ + 32 hex, and only their hash is kept", () => {
        const token = newRegistrationToken();
        expect(looksLikeRegistrationToken(token)).toBe(true);
        expect(looksLikeRegistrationToken(`${token}x`)).toBe(false);
        expect(looksLikeRegistrationToken("flreg_XYZ")).toBe(false);
        expect(hashToken(token)).toMatch(/^[0-9a-f]{64}$/);
        expect(hashToken(token)).not.toContain(token.slice(6));
        expect(newRegistrationToken()).not.toBe(token);
    });
});

describe("computer keys", () => {
    const { privateKey, publicKey } = generateKeyPairSync("ed25519");
    const spki = publicKey.export({ type: "spki", format: "der" }).toString("base64");

    it("accept Ed25519 only", () => {
        expect(parsePublicKey(spki)).toBeDefined();
        const ec = generateKeyPairSync("ec", { namedCurve: "prime256v1" }).publicKey.export({ type: "spki", format: "der" }).toString("base64");
        expect(parsePublicKey(ec)).toBeUndefined();
        expect(parsePublicKey("not a key")).toBeUndefined();
    });

    it("verify a signature over exactly the signed message", () => {
        const message = HOST_SESSION_MESSAGE("c1", 1000);
        const signature = sign(null, Buffer.from(message), privateKey).toString("base64");
        expect(verifySignature(spki, message, signature)).toBe(true);
        expect(verifySignature(spki, HOST_SESSION_MESSAGE("c2", 1000), signature)).toBe(false);
        expect(verifySignature(spki, message, "AAAA")).toBe(false);
    });
});

describe("fleet-host versions", () => {
    it("compare by number, ignoring pre-release suffixes", () => {
        expect(compareVersions("0.1.0", "0.1.0")).toBe(0);
        expect(compareVersions("0.2.0", "0.10.0")).toBe(-1);
        expect(compareVersions("1.0.0", "0.9.9")).toBe(1);
        expect(compareVersions("0.2.0-staging.abc", "0.2.0")).toBe(0);
        expect(compareVersions("0.1.0-dev", "0.1.0")).toBe(0);
    });
});

describe("computer billing periods", () => {
    const month = monthOf(Date.UTC(2026, 10, 15));
    const day = (d: number) => Date.UTC(2026, 10, d, 12);

    it("bill from registration to removal", () => {
        expect(periodDays({ start: Date.UTC(2026, 9, 1) }, month)).toBe(30);
        expect(periodDays({ start: day(11) }, month)).toBe(20);
        expect(periodDays({ start: day(11), end: day(21) }, month)).toBe(10);
        expect(periodDays({ start: Date.UTC(2026, 9, 1), end: day(6) }, month)).toBe(5);
    });

    it("bill nothing for periods outside the month", () => {
        expect(periodDays({ start: Date.UTC(2026, 11, 2) }, month)).toBe(0);
        expect(periodDays({ start: Date.UTC(2026, 8, 1), end: Date.UTC(2026, 9, 1) }, month)).toBe(0);
    });
});

describe("member billing days", () => {
    const month = monthOf(Date.UTC(2026, 10, 15));
    const at = (d: number, h = 12) => Date.UTC(2026, 10, d, h);

    it("counts each day with any active time once", () => {
        //-- hired on the 11th, still active: the 11th to the 30th
        expect(activeDays([{ start: at(11) }], month)).toBe(20);
        //-- active 90 minutes on one day: one day
        expect(activeDays([{ start: at(5, 10), end: at(5, 11) + 30 * 60 * 1000 }], month)).toBe(1);
        //-- deactivated on the 10th, reactivated on the 10th: the day counts once
        expect(activeDays([{ start: at(1), end: at(10, 9) }, { start: at(10, 15) }], month)).toBe(30);
    });

    it("does not bill days spent deactivated", () => {
        //-- active the 1st to the 5th, deactivated, back on the 21st
        expect(activeDays([{ start: Date.UTC(2026, 9, 20), end: at(5) }, { start: at(21) }], month)).toBe(5 + 10);
        //-- deactivated all month
        expect(activeDays([{ start: Date.UTC(2026, 8, 1), end: Date.UTC(2026, 9, 1) }], month)).toBe(0);
    });
});
