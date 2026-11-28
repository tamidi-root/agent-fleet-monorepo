import type { AbstractDbAdapter } from "@clairejs/orm";
import { describe, expect, it } from "vitest";

import { SessionScope, SessionService } from "../src/services/session-service";
import type { SigningKeyService } from "../src/services/signing-key-service";

const signingKeys = { getSecret: async () => "test-secret" } as Pick<SigningKeyService, "getSecret"> as SigningKeyService;
const service = new SessionService({} as AbstractDbAdapter, signingKeys);

describe("session service", () => {
    it("issues console tokens for the console audience", async () => {
        const token = await service.generateConsoleToken({ id: "u1", userId: "i1", email: "a@example.com" });
        const payload = await service.decodeAccessToken(token.token);

        expect(payload).toMatchObject({ id: "u1", principalId: "i1", scope: SessionScope.CONSOLE });
        await expect(service.decodeRefreshToken(token.refreshToken!, SessionScope.CONSOLE)).resolves.toMatchObject({ id: "u1" });
    });

    it("issues admin tokens for the admin audience only", async () => {
        const token = await service.generateAdminToken("root@tamidi.com");
        const payload = await service.decodeAccessToken(`Bearer ${token.token}`);

        expect(payload).toMatchObject({ email: "root@tamidi.com", scope: SessionScope.ADMIN });
        await expect(service.decodeRefreshToken(token.refreshToken!, SessionScope.CONSOLE)).rejects.toMatchObject({ name: "SESSION_EXPIRED" });
    });

    it("rejects a refresh token used as an access token", async () => {
        const token = await service.generateConsoleToken({ id: "u1", userId: "i1", email: "a@example.com" });
        await expect(service.decodeAccessToken(token.refreshToken!)).rejects.toMatchObject({ name: "INVALID_TOKEN" });
    });

    it("rejects tokens signed with another secret", async () => {
        const other = new SessionService({} as AbstractDbAdapter, { getSecret: async () => "other" } as SigningKeyService);
        const token = await other.generateConsoleToken({ id: "u1", userId: "i1", email: "a@example.com" });
        await expect(service.decodeAccessToken(token.token)).rejects.toMatchObject({ name: "INVALID_TOKEN" });
    });
});
