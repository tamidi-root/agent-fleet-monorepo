import { chmodSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { AgentHost, pullLock, RUNTIME_LABEL } from "../src/agent-host";
import type { AgentKeyStore } from "../src/agent-keys";
import type { HostApi } from "../src/api";
import type { Logger } from "../src/log";

const silent: Logger = { info: () => undefined, warn: () => undefined, error: () => undefined };
const AGENT = "6b0e8fdda23bd5a6ed2dc6d0";
const IMAGE = "ghcr.io/tamidi-root/agent-fleet-runtime:staging";

//-- a fake docker: the local image's id and the container's state come from files the test writes; every call is logged
const fakeDocker = (dir: string) => {
    const file = path.join(dir, "docker");
    const log = path.join(dir, "calls.jsonl");
    writeFileSync(
        file,
        `#!/usr/bin/env node
const fs = require("fs");
const args = process.argv.slice(2);
const read = (name) => { try { return fs.readFileSync(${JSON.stringify(dir)} + "/" + name, "utf8").trim(); } catch { return ""; } };
fs.appendFileSync(${JSON.stringify(log)}, JSON.stringify(args) + "\\n");
if (args[0] === "image" && args[1] === "inspect") { const id = read("image"); if (!id) process.exit(1); console.log(id); process.exit(0); }
if (args[0] === "inspect") { const state = read("container"); if (!state) process.exit(1); console.log(state); process.exit(0); }
if (args[0] === "pull") {
    //-- "slow": still downloading; otherwise the tag's current image (unchanged if it is already here)
    if (read("slow")) { setTimeout(() => process.exit(0), 60000); return; }
    if (!read("image")) fs.writeFileSync(${JSON.stringify(dir)} + "/image", "sha256:pulled");
    process.exit(0);
}
if (args[0] === "image" && args[1] === "ls") { console.log(read("dangling")); process.exit(0); }
if (args[0] === "image" && args[1] === "rm") { if (read("in-use").split(" ").includes(args[2])) process.exit(1); process.exit(0); }
if (args[0] === "rm") { fs.rmSync(${JSON.stringify(dir)} + "/container", { force: true }); process.exit(0); }
if (args[0] === "run") { fs.writeFileSync(${JSON.stringify(dir)} + "/container", "true " + (read("image") || "none")); process.exit(0); }
process.exit(0);
`,
    );
    chmodSync(file, 0o755);
    return {
        file,
        calls: () =>
            readFileSync(log, "utf8")
                .trim()
                .split("\n")
                .filter(Boolean)
                .map((line) => JSON.parse(line) as string[]),
        set: (name: "image" | "container" | "slow" | "dangling" | "in-use", value: string) => writeFileSync(path.join(dir, name), value),
    };
};

describe("the agents' runtime containers", () => {
    let dir: string;
    let docker: ReturnType<typeof fakeDocker>;
    let host: AgentHost;

    beforeEach(() => {
        dir = mkdtempSync(path.join(os.tmpdir(), "fleet-agent-host-"));
        docker = fakeDocker(dir);
        host = new AgentHost({
            api: {} as HostApi,
            apiUrl: "https://api.example",
            computerId: "c1",
            tenantKey: { fingerprint: "f", encryptionPublicKey: "", signingPublicKey: "" },
            store: { read: () => ({ endorsed: true }) } as unknown as AgentKeyStore,
            runDir: path.join(dir, "run"),
            log: silent,
            docker: docker.file,
            lockDir: dir,
        });
    });
    afterEach(async () => {
        await host.stop();
        rmSync(dir, { recursive: true, force: true });
    });

    const runs = () => docker.calls().filter((call) => call[0] === "run");
    const settle = () => new Promise((resolve) => setTimeout(resolve, 300));

    it("runs the image the platform names, once it is pulled", async () => {
        await host.sync([{ agentId: AGENT }], "token", IMAGE);
        await settle();
        await host.sync([{ agentId: AGENT }], "token", IMAGE);
        //-- pulled first (in the background), then started from it, once
        const order = docker.calls().map((call) => call[0]);
        expect(order.indexOf("pull")).toBeGreaterThanOrEqual(0);
        expect(order.indexOf("pull")).toBeLessThan(order.indexOf("run"));
        expect(runs()).toHaveLength(1);
        expect(runs()[0].at(-1)).toBe(IMAGE);
    });

    it("starts nothing while the image is still being pulled", async () => {
        docker.set("slow", "1");
        await host.sync([{ agentId: AGENT }], "token", IMAGE);
        await settle();
        await host.sync([{ agentId: AGENT }], "token", IMAGE);
        expect(docker.calls().filter((call) => call[0] === "pull")).toHaveLength(1);
        expect(runs()).toEqual([]);
    });

    it("recreates a container that runs an older image (its volume stays)", async () => {
        docker.set("image", "sha256:new");
        docker.set("container", "true sha256:old");
        await host.sync([{ agentId: AGENT }], "token", IMAGE);
        expect(docker.calls()).toContainEqual(["rm", "-f", `fleet-agent-${AGENT}`]);
        expect(runs()).toHaveLength(1);
        expect(runs()[0]).toContain(`fleet-agent-${AGENT}:/fleet`);
    });

    it("leaves a container on the current image alone", async () => {
        docker.set("image", "sha256:same");
        docker.set("container", "true sha256:same");
        await host.sync([{ agentId: AGENT }], "token", IMAGE);
        expect(runs()).toEqual([]);
        expect(docker.calls().some((call) => call[0] === "rm")).toBe(false);
    });

    it("removes old runtime images no container uses", async () => {
        docker.set("image", "sha256:same");
        docker.set("container", "true sha256:same");
        docker.set("dangling", "sha256:old1\nsha256:old2");
        docker.set("in-use", "sha256:old2");
        await host.sync([{ agentId: AGENT }], "token", IMAGE);
        await host.sync([{ agentId: AGENT }], "token", IMAGE);
        const listed = docker.calls().filter((call) => call[0] === "image" && call[1] === "ls");
        //-- only untagged images with the runtime's label, and not on every heartbeat
        expect(listed).toEqual([["image", "ls", "-q", "--no-trunc", "--filter", "dangling=true", "--filter", `label=${RUNTIME_LABEL}`]]);
        const removed = docker.calls().filter((call) => call[0] === "image" && call[1] === "rm");
        expect(removed).toEqual([
            ["image", "rm", "sha256:old1"],
            ["image", "rm", "sha256:old2"],
        ]);
        expect(removed.some((call) => call.includes("-f"))).toBe(false);
    });
});

describe("one pull of an image per machine", () => {
    let dir: string;
    beforeEach(() => {
        dir = mkdtempSync(path.join(os.tmpdir(), "pull-lock-"));
    });
    afterEach(() => rmSync(dir, { recursive: true, force: true }));

    it("a second fleet-host waits while the first pulls, and pulls once it is done", () => {
        const first = pullLock(IMAGE, dir);
        expect(first).toBeDefined();
        expect(pullLock(IMAGE, dir)).toBeUndefined();
        //-- another image is its own pull
        expect(pullLock("ghcr.io/tamidi-root/agent-fleet-runtime:stable", dir)).toBeDefined();
        first!.release();
        expect(pullLock(IMAGE, dir)).toBeDefined();
    });

    it("a lock its holder left behind is taken over: the holder died, or it outlived the pull timeout", () => {
        const taken = pullLock(IMAGE, dir)!;
        const file = readdirSync(dir).find((name) => name.endsWith(".lock"))!;
        writeFileSync(path.join(dir, file), "999999999");
        expect(pullLock(IMAGE, dir)).toBeDefined();
        taken.release();
        writeFileSync(path.join(dir, file), String(process.pid));
        expect(pullLock(IMAGE, dir)).toBeUndefined();
        expect(pullLock(IMAGE, dir, Date.now() + 32 * 60_000)).toBeDefined();
    });
});
