import { createPublicKey, verify } from "node:crypto";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";

import { HOST_SESSION_MESSAGE } from "common/host-protocol";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { ApiError, type HostApi } from "../src/api";
import { generateComputerKey, signMessage } from "../src/keys";
import { cleanupLocal, handleRemoval } from "../src/lifecycle";
import type { Logger } from "../src/log";
import { Runner } from "../src/runner";
import type { ServiceManager, ServiceStatus } from "../src/service";
import { InstanceState, listInstances } from "../src/state";

const silent: Logger = { info: () => undefined, warn: () => undefined, error: () => undefined };

class FakeService implements ServiceManager {
    readonly kind = "fake";
    calls: string[] = [];
    unavailable() {
        return undefined;
    }
    install(name: string) {
        this.calls.push(`install ${name}`);
    }
    stop(name: string) {
        this.calls.push(`stop ${name}`);
    }
    uninstall(name: string, self: boolean) {
        this.calls.push(`uninstall ${name}${self ? " self" : ""}`);
    }
    status(): ServiceStatus {
        return "running";
    }
    restartSoon(name: string) {
        this.calls.push(`restart ${name}`);
    }
}

type Api = Pick<HostApi, "signIn" | "heartbeat" | "acknowledgeRemoval">;
const fakeApi = (overrides: Partial<Api>) =>
    ({
        signIn: async () => ({ removed: false, accessToken: "t", expiresAt: Date.now() + 15 * 60_000 }),
        heartbeat: async () => ({ removed: false }),
        acknowledgeRemoval: async () => ({ ok: true }),
        ...overrides,
    }) as unknown as HostApi;

let root: string;
let state: InstanceState;
let key: ReturnType<typeof generateComputerKey>;

beforeEach(() => {
    root = mkdtempSync(path.join(os.tmpdir(), "fleet-host-test-"));
    state = new InstanceState("home-server-1", "linux", root);
    key = generateComputerKey();
    state.create();
    state.writeKey(key.privateKeyPem);
    state.writeConfig({ name: "home-server-1", computerId: "c1", api: "http://api", registeredAt: 1, tenantKey: { fingerprint: "", encryptionPublicKey: "", signingPublicKey: "" } });
});

afterEach(() => rmSync(root, { recursive: true, force: true }));

describe("computer key", () => {
    it("signs the way the platform verifies (Ed25519, SPKI DER public key)", () => {
        const message = HOST_SESSION_MESSAGE("c1", 1234);
        const signature = signMessage(key.privateKeyPem, message);
        const publicKey = createPublicKey({ key: Buffer.from(key.publicKey, "base64"), format: "der", type: "spki" });
        expect(publicKey.asymmetricKeyType).toBe("ed25519");
        expect(verify(null, Buffer.from(message), publicKey, Buffer.from(signature, "base64"))).toBe(true);
        expect(verify(null, Buffer.from(HOST_SESSION_MESSAGE("c1", 1235)), publicKey, Buffer.from(signature, "base64"))).toBe(false);
    });
});

describe("instance state", () => {
    it("lists computers and removes one completely", () => {
        expect(listInstances("linux", root).map((instance) => instance.name)).toEqual(["home-server-1"]);
        state.markRemoved();
        state.remove();
        expect(existsSync(state.dir)).toBe(false);
        expect(listInstances("linux", root)).toEqual([]);
        //-- again: nothing to do
        state.remove();
    });
});

describe("cleanup", () => {
    it("stops the service, removes the state, then the service (manual cleanup)", () => {
        const service = new FakeService();
        cleanupLocal(state, service, false);
        expect(service.calls).toEqual(["stop home-server-1", "uninstall home-server-1"]);
        expect(state.exists()).toBe(false);
    });

    it("does not stop its own service process", () => {
        const service = new FakeService();
        cleanupLocal(state, service, true);
        expect(service.calls).toEqual(["uninstall home-server-1 self"]);
    });
});

describe("removal", () => {
    it("marks, acknowledges, then cleans up", async () => {
        const service = new FakeService();
        const acks: string[] = [];
        const api = fakeApi({
            acknowledgeRemoval: async (computerId) => {
                //-- the marker is written before the acknowledgement
                expect(state.isRemoved()).toBe(true);
                acks.push(computerId);
                return { ok: true };
            },
        });
        expect(await handleRemoval(state, { api, service, log: silent }, true)).toBe(true);
        expect(acks).toEqual(["c1"]);
        expect(state.exists()).toBe(false);
    });

    it("cleans up when the platform no longer knows the computer", async () => {
        const api = fakeApi({ acknowledgeRemoval: async () => Promise.reject(new ApiError(401, "UNKNOWN_COMPUTER", "not registered")) });
        expect(await handleRemoval(state, { api, service: new FakeService(), log: silent }, true)).toBe(true);
        expect(state.exists()).toBe(false);
    });

    it("keeps running when the computer was not removed after all", async () => {
        const api = fakeApi({ acknowledgeRemoval: async () => Promise.reject(new ApiError(422, "BAD_USER_INPUT", "not removed")) });
        expect(await handleRemoval(state, { api, service: new FakeService(), log: silent }, true)).toBe(false);
        expect(state.exists()).toBe(true);
        expect(state.isRemoved()).toBe(false);
    });

    it("cleans up anyway when the platform cannot be reached for a while", async () => {
        let attempts = 0;
        const api = fakeApi({
            acknowledgeRemoval: async () => {
                attempts++;
                throw new Error("network down");
            },
        });
        expect(await handleRemoval(state, { api, service: new FakeService(), log: silent, sleep: async () => undefined, ackForMs: 30_000 }, true)).toBe(true);
        expect(attempts).toBeGreaterThan(1);
        expect(state.exists()).toBe(false);
    });
});

describe("runner", () => {
    it("never wipes a computer the platform does not know (e.g. a wrong API URL)", async () => {
        const service = new FakeService();
        let signIns = 0;
        const api = fakeApi({
            signIn: async () => {
                signIns++;
                throw new ApiError(401, "UNKNOWN_COMPUTER", "not registered");
            },
        });
        const runner: Runner = new Runner(state, {
            api,
            service,
            log: silent,
            metrics: () => ({}),
            sleep: async (): Promise<void> => {
                if (signIns >= 3) runner.stop();
            },
        });
        expect(await runner.run()).toBe("stopped");
        expect(state.exists()).toBe(true);
        expect(service.calls).toEqual([]);
    });

    it("acknowledges and cleans up when a heartbeat says removed", async () => {
        const service = new FakeService();
        const api = fakeApi({ heartbeat: async () => ({ removed: true }) });
        const runner = new Runner(state, { api, service, log: silent, metrics: () => ({ cpuPct: 1 }), sleep: async () => undefined });
        expect(await runner.run()).toBe("removed");
        expect(state.exists()).toBe(false);
        expect(service.calls).toEqual(["uninstall home-server-1 self"]);
    });

    it("cleans up when sign-in says removed (the machine was offline when it was removed)", async () => {
        const api = fakeApi({ signIn: async () => ({ removed: true }) });
        const runner = new Runner(state, { api, service: new FakeService(), log: silent, metrics: () => ({}), sleep: async () => undefined });
        expect(await runner.run()).toBe("removed");
        expect(state.exists()).toBe(false);
    });

    it("finishes an interrupted cleanup from the marker", async () => {
        state.markRemoved();
        const api = fakeApi({ signIn: async () => Promise.reject(new Error("must not sign in")) });
        const runner = new Runner(state, { api, service: new FakeService(), log: silent, metrics: () => ({}) });
        expect(await runner.run()).toBe("removed");
        expect(state.exists()).toBe(false);
    });

    it("removes a service left behind without its state", async () => {
        state.remove();
        const service = new FakeService();
        const runner = new Runner(state, { api: fakeApi({}), service, log: silent, metrics: () => ({}) });
        expect(await runner.run()).toBe("orphaned");
        expect(service.calls).toEqual(["uninstall home-server-1 self"]);
    });

    it("stops when fleet-host is too old", async () => {
        const api = fakeApi({ signIn: async () => Promise.reject(new ApiError(426, "FLEET_HOST_OUTDATED", "too old")) });
        const runner = new Runner(state, { api, service: new FakeService(), log: silent, metrics: () => ({}) });
        expect(await runner.run()).toBe("outdated");
        expect(state.exists()).toBe(true);
    });

    it("too old: updates itself when it can, and restarts on the new binary", async () => {
        const api = fakeApi({ signIn: async () => Promise.reject(new ApiError(426, "FLEET_HOST_OUTDATED", "too old")) });
        const runner = new Runner(state, { api, service: new FakeService(), log: silent, metrics: () => ({}), update: async () => true });
        expect(await runner.run()).toBe("updated");
    });

    it("looks for a new fleet-host a while after the start, then hourly, and restarts when one is in place", async () => {
        let now = 1_000_000;
        const checks: number[] = [];
        const runner = new Runner(state, {
            api: fakeApi({ signIn: async () => ({ removed: false, accessToken: "t", expiresAt: now + 15 * 60_000 }) }),
            service: new FakeService(),
            log: silent,
            metrics: () => ({}),
            now: () => now,
            sleep: async (ms) => void (now += ms),
            update: async () => {
                checks.push(now);
                //-- the first check fails (the site is down): tried again at the next one
                if (checks.length === 1) throw new Error("offline");
                return checks.length === 3;
            },
        });
        expect(await runner.run()).toBe("updated");
        expect(checks.length).toBe(3);
        expect(checks[0] - 1_000_000).toBeGreaterThanOrEqual(5 * 60_000);
        expect(checks[1] - checks[0]).toBeGreaterThanOrEqual(60 * 60_000);
    });
});
