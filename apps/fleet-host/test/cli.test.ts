import { describe, expect, it } from "vitest";

import { DEFAULT_API, parseArgs } from "../src/cli";

describe("fleet-host cli", () => {
    const KEY = "x".repeat(43);
    const SECRET = "ab".repeat(32);

    it("parses register with a token, the pinned company key and the one-time secret", () => {
        expect(parseArgs(["register", "--token", "abc", "--tenant-key", KEY, "--secret", SECRET, "--api", "http://localhost:4000"])).toEqual({
            name: "register",
            token: "abc",
            tenantKey: KEY,
            secret: SECRET,
            api: "http://localhost:4000",
        });
    });

    it("defaults to the production API", () => {
        expect(parseArgs(["register", "--token", "abc", "--tenant-key", KEY, "--secret", SECRET])).toEqual({ name: "register", token: "abc", tenantKey: KEY, secret: SECRET, api: DEFAULT_API });
    });

    it("refuses register without a token or the company key", () => {
        expect(() => parseArgs(["register", "--tenant-key", KEY])).toThrow("--token");
        expect(() => parseArgs(["register", "--token", "abc"])).toThrow("--tenant-key");
        expect(() => parseArgs(["register", "--token", "abc", "--tenant-key", "short"])).toThrow("--tenant-key");
        expect(() => parseArgs(["register", "--token", "abc", "--tenant-key", KEY])).toThrow("--secret");
        expect(() => parseArgs(["register", "--token", "abc", "--tenant-key", KEY, "--secret", "not-hex"])).toThrow("--secret");
    });

    it("takes a computer name for run, unregister and cleanup", () => {
        expect(parseArgs(["run", "home-server-1"])).toEqual({ name: "run", computer: "home-server-1" });
        expect(parseArgs(["unregister", "ws-2"])).toEqual({ name: "unregister", computer: "ws-2" });
        expect(parseArgs(["cleanup", "ws-2"])).toEqual({ name: "cleanup", computer: "ws-2" });
    });

    it("refuses names that are not computer names (they become paths and service names)", () => {
        expect(() => parseArgs(["cleanup", "../etc"])).toThrow("computer name");
        expect(() => parseArgs(["run", "Home Server"])).toThrow("computer name");
        expect(() => parseArgs(["unregister"])).toThrow("computer name");
    });

    it("prints the version and falls back to help", () => {
        expect(parseArgs(["--version"])).toEqual({ name: "version" });
        expect(parseArgs(["status"])).toEqual({ name: "status" });
        expect(parseArgs([])).toEqual({ name: "help" });
    });
});
