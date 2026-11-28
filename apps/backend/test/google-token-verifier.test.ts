import { exportJWK, generateKeyPair, SignJWT } from "jose";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { config } from "../src/config/config";
import { GoogleTokenVerifier } from "../src/services/identity/google-token-verifier";

let server: Server;
let privateKey: Awaited<ReturnType<typeof generateKeyPair>>["privateKey"];

const sign = (claims: Record<string, unknown>, audience = config.GOOGLE_CLIENT_ID) =>
    new SignJWT({ email: "Owner@Example.com", email_verified: true, ...claims })
        .setProtectedHeader({ alg: "RS256", kid: "k1" })
        .setIssuer("https://accounts.google.com")
        .setAudience(audience)
        .setSubject("google-sub")
        .setIssuedAt()
        .setExpirationTime("5m")
        .sign(privateKey);

beforeAll(async () => {
    const keys = await generateKeyPair("RS256");
    privateKey = keys.privateKey;
    const jwk = { ...(await exportJWK(keys.publicKey)), kid: "k1", alg: "RS256" };

    server = createServer((_req, res) => res.end(JSON.stringify({ keys: [jwk] })));
    await new Promise<void>((resolve) => server.listen(0, resolve));
    config.GOOGLE_JWKS_URL = `http://localhost:${(server.address() as AddressInfo).port}/certs`;
});

afterAll(() => server.close());

describe("google token verifier", () => {
    it("accepts a Google ID token for our client and lowercases the email", async () => {
        await expect(new GoogleTokenVerifier().verify(await sign({}))).resolves.toMatchObject({
            sub: "google-sub",
            email: "owner@example.com",
        });
    });

    it("rejects a token for another client", async () => {
        await expect(new GoogleTokenVerifier().verify(await sign({}, "someone-else"))).rejects.toMatchObject({
            name: "INVALID_CREDENTIALS",
        });
    });

    it("rejects an unverified email", async () => {
        await expect(new GoogleTokenVerifier().verify(await sign({ email_verified: false }))).rejects.toMatchObject({
            name: "INVALID_CREDENTIALS",
        });
    });
});
