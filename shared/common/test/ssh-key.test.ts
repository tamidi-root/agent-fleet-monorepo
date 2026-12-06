import { execFileSync } from "node:child_process";
import { createPublicKey } from "node:crypto";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

import { generateSshKeyPair } from "../src";

//-- reads an ssh-rsa line's wire format back to its exponent and modulus
const parseSshRsa = (line: string) => {
    const [type, body] = line.split(" ");
    const bytes = Buffer.from(body!, "base64");
    const parts: Buffer[] = [];
    let offset = 0;
    while (offset < bytes.length) {
        const length = bytes.readUInt32BE(offset);
        parts.push(bytes.subarray(offset + 4, offset + 4 + length));
        offset += 4 + length;
    }
    return { type, name: parts[0]!.toString(), e: parts[1]!, n: parts[2]! };
};

const unsigned = (mpint: Buffer) => (mpint[0] === 0 ? mpint.subarray(1) : mpint);

const hasSshKeygen = (() => {
    try {
        execFileSync("ssh-keygen", ["-?"], { stdio: "ignore" });
        return true;
    } catch (error) {
        //-- `-?` exits non-zero but proves it is there
        return (error as NodeJS.ErrnoException).code !== "ENOENT";
    }
})();

describe("ssh key", async () => {
    const pair = await generateSshKeyPair("agent-ada");

    it("is a PKCS#8 PEM and an ssh-rsa line", () => {
        expect(pair.privateKeyPem).toMatch(/^-----BEGIN PRIVATE KEY-----\n([A-Za-z0-9+/=]{1,64}\n)+-----END PRIVATE KEY-----\n$/);
        expect(pair.publicKey).toMatch(/^ssh-rsa [A-Za-z0-9+/]+=* agent-ada$/);
    });

    it("holds the private key's exponent and modulus", () => {
        const parsed = parseSshRsa(pair.publicKey);
        expect(parsed.type).toBe("ssh-rsa");
        expect(parsed.name).toBe("ssh-rsa");
        //-- mpints: positive, so a set top bit gets a 0x00 first
        expect(parsed.n[0]).toBe(0);
        expect(parsed.n[1]! & 0x80).toBeTruthy();

        const jwk = createPublicKey(pair.privateKeyPem).export({ format: "jwk" });
        expect(unsigned(parsed.n).equals(Buffer.from(jwk.n!, "base64url"))).toBe(true);
        expect(unsigned(parsed.e).equals(Buffer.from(jwk.e!, "base64url"))).toBe(true);
        expect(unsigned(parsed.n).length).toBe(512);
    });

    it.skipIf(!hasSshKeygen)("is read by ssh-keygen", () => {
        const dir = mkdtempSync(join(tmpdir(), "ssh-key-"));
        try {
            const file = join(dir, "id_rsa");
            writeFileSync(file, pair.privateKeyPem, { mode: 0o600 });
            const derived = execFileSync("ssh-keygen", ["-y", "-f", file], { encoding: "utf8" }).trim();
            expect(derived.split(" ").slice(0, 2).join(" ")).toBe(pair.publicKey.split(" ").slice(0, 2).join(" "));
        } finally {
            rmSync(dir, { recursive: true, force: true });
        }
    });
});
