import { existsSync, mkdtempSync, readdirSync, rmSync } from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import type { AgentKeyStore } from "../src/agent-keys";
import { KeySocket, type KeySocketDeps } from "../src/key-socket";
import type { Logger } from "../src/log";

const silent: Logger = { info: () => undefined, warn: () => undefined, error: () => undefined };
const deps: KeySocketDeps = {
    agentId: "a1",
    computerId: "c1",
    tenantKey: { fingerprint: "f", encryptionPublicKey: "", signingPublicKey: "" },
    store: { read: () => undefined } as unknown as AgentKeyStore,
    session: async () => ({ token: "t", expiresAt: 0 }),
    log: silent,
};

describe("the key socket", () => {
    let dir: string;
    beforeEach(() => {
        dir = mkdtempSync(path.join(os.tmpdir(), "fleet-socket-"));
    });
    afterEach(() => rmSync(dir, { recursive: true, force: true }));

    it("a restart that overlaps the old process's exit keeps the new socket", async () => {
        const file = path.join(dir, "keys.sock");
        const old = new KeySocket(file, deps);
        await old.start();
        const fresh = new KeySocket(file, deps);
        await fresh.start();
        await old.stop();
        expect(existsSync(file)).toBe(true);
        //-- and it answers through the link
        const whoami = await new Promise<number>((resolve, reject) => http.get({ socketPath: file, path: "/whoami" }, (res) => resolve(res.statusCode || 0)).on("error", reject));
        expect(whoami).toBe(200);
        await fresh.stop();
        expect(existsSync(file)).toBe(false);
        expect(readdirSync(dir)).toEqual([]);
    });
});
