import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import type { Logger } from "../src/log";
import { type SidecarImage, Sidecars } from "../src/sidecars";

const silent: Logger = { info: () => undefined, warn: () => undefined, error: () => undefined };
const DIGEST = `sha256:${"a".repeat(64)}`;

//-- a fake docker: records each call (argv, and the credential variable's value as docker would read it from its own
//-- environment), answers inspect and ps like a machine with the agent's container running and no sidecars yet
const fakeDocker = (dir: string) => {
    const file = path.join(dir, "docker");
    const log = path.join(dir, "calls.jsonl");
    writeFileSync(
        file,
        `#!/usr/bin/env node
const fs = require("fs");
const args = process.argv.slice(2);
fs.appendFileSync(${JSON.stringify(log)}, JSON.stringify({ args, env: process.env.NOTES_TOKEN || null }) + "\\n");
if (args[0] === "inspect") {
    const name = args[args.length - 1];
    if (name.startsWith("fleet-agent-")) { process.stdout.write(args[2].includes("StartedAt") ? "2026-12-01T00:00:00Z\\n" : "true\\n"); process.exit(0); }
    process.exit(1);
}
process.exit(0);
`,
    );
    chmodSync(file, 0o755);
    return { file, calls: () => readFileSync(log, "utf8").trim().split("\n").filter(Boolean).map((line) => JSON.parse(line) as { args: string[]; env: string | null }) };
};

const offering = (connectors: unknown[]) =>
    (async (url: string, init?: RequestInit) => {
        expect(url).toBe("http://api.test/agent-runtime/connectors");
        expect(new Headers(init?.headers).get("authorization")).toBe("Bearer agent-token");
        return new Response(JSON.stringify({ connectors }), { status: 200 });
    }) as typeof fetch;

const image = (extra: Partial<SidecarImage> = {}): SidecarImage => ({ image: "ghcr.io/tamidi/fleet-mcp-notes", digest: DIGEST, port: 8800, workspace: "NONE", ...extra });

describe("local MCP sidecars", () => {
    let dir: string;
    let docker: ReturnType<typeof fakeDocker>;
    const make = (connectors: unknown[], extra: { dev?: boolean; imageKey?: string } = {}) =>
        new Sidecars({
            apiUrl: "http://api.test",
            log: silent,
            docker: docker.file,
            cosign: "true",
            dev: !!extra.dev,
            ...(extra.imageKey && { imageKey: extra.imageKey }),
            agentContainer: (agentId) => `fleet-agent-${agentId}`,
            agentVolume: (agentId) => `fleet-agent-${agentId}`,
            fetchFn: offering(connectors),
        });

    beforeEach(() => {
        dir = mkdtempSync(path.join(os.tmpdir(), "fleet-sidecars-"));
        docker = fakeDocker(dir);
    });
    afterEach(() => rmSync(dir, { recursive: true, force: true }));

    it("runs only a local connector the platform offers this agent", async () => {
        const sidecars = make([{ id: "c1", transport: "REMOTE" }]);
        await expect(sidecars.start("a1", "agent-token", { connectorId: "c1" })).rejects.toThrow("isn't a local one offered to this agent");
        await expect(sidecars.start("a1", "agent-token", { connectorId: "c2" })).rejects.toThrow("isn't a local one offered to this agent");
    });

    it("refuses an image it can't verify outside development", async () => {
        await expect(make([{ id: "c1", transport: "LOCAL", image: image({ digest: "" }) }]).start("a1", "agent-token", { connectorId: "c1" })).rejects.toThrow("no published digest");
        await expect(make([{ id: "c1", transport: "LOCAL", image: image() }]).start("a1", "agent-token", { connectorId: "c1" })).rejects.toThrow("No release key");
        await expect(make([{ id: "c1", transport: "LOCAL", image: image({ digest: "sha256:nope" }) }], { imageKey: "/k.pub" }).start("a1", "agent-token", { connectorId: "c1" })).rejects.toThrow(
            "Invalid image digest",
        );
    });

    it("starts a verified image in the agent's namespace; the credential only in its environment", async () => {
        const sidecars = make([{ id: "c1", transport: "LOCAL", image: image({ credentialEnv: "NOTES_TOKEN" }) }], { imageKey: "/k.pub" });
        await expect(sidecars.start("a1", "agent-token", { connectorId: "c1" })).rejects.toThrow("needs the agent's credential");
        expect(await sidecars.start("a1", "agent-token", { connectorId: "c1", credential: "secret-123" })).toEqual({ url: "http://127.0.0.1:8800/mcp", started: true });

        const run = docker.calls().find((call) => call.args[0] === "run")!;
        expect(run.args).toEqual(expect.arrayContaining(["--network", "container:fleet-agent-a1", "--cap-drop", "ALL", "--read-only", "-e", "NOTES_TOKEN", "-e", "FLEET_MCP_ENV=NOTES_TOKEN", "-e", "FLEET_MCP_PORT=8800"]));
        expect(run.args[run.args.length - 1]).toBe(`ghcr.io/tamidi/fleet-mcp-notes@${DIGEST}`);
        //-- never on a command line, only in docker's own environment
        expect(docker.calls().some((call) => call.args.join(" ").includes("secret-123"))).toBe(false);
        expect(run.env).toBe("secret-123");
        //-- no workspace for a server that doesn't need one
        expect(run.args.some((arg) => arg.startsWith("type=volume"))).toBe(false);
    });

    it("mounts only the agent's work directory, read-only when the catalog says so", async () => {
        await make([{ id: "c1", transport: "LOCAL", image: image({ workspace: "READ" }) }], { imageKey: "/k.pub" }).start("a1", "agent-token", { connectorId: "c1" });
        const run = docker.calls().find((call) => call.args[0] === "run")!;
        expect(run.args).toContain("type=volume,src=fleet-agent-a1,dst=/fleet/work,volume-subpath=work,readonly");
    });

    it("runs a local build without a digest in development only", async () => {
        const url = await make([{ id: "c1", transport: "LOCAL", image: image({ digest: "" }) }], { dev: true }).start("a1", "agent-token", { connectorId: "c1" });
        expect(url.url).toBe("http://127.0.0.1:8800/mcp");
        expect(docker.calls().find((call) => call.args[0] === "run")!.args.at(-1)).toBe("ghcr.io/tamidi/fleet-mcp-notes");
    });
});
