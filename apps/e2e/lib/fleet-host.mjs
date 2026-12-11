//-- Computers for the e2e: fleet-host from source in development mode (no service), registered with the command the
//-- console shows and run on a local runtime image. Each computer gets its own folder; stop() ends them all.
import { spawn, spawnSync } from "node:child_process";
import { mkdtempSync, openSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const fleetHost = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../fleet-host");

export const computers = (image) => {
    const root = mkdtempSync(path.join(os.tmpdir(), "e2e-fleet-host-"));
    const env = { ...process.env, FLEET_HOST_DEV: "1", FLEET_HOST_ROOT: root };
    const running = [];
    return {
        root,
        //-- `command`: "fleet-host register --token … --api …" as the console shows it
        start(name, command) {
            const args = command.replace(/^.*?fleet-host register\s+/, "").split(/\s+/).filter(Boolean);
            const registered = spawnSync("npx", ["tsx", "src/index.ts", "register", ...args, "--name", name], { cwd: fleetHost, env, encoding: "utf8", timeout: 180_000 });
            if (registered.status !== 0) throw new Error(`fleet-host register ${name} failed: ${(registered.stderr || registered.stdout).replace(/flreg_\w+/g, "flreg_…").slice(-800)}`);
            const log = openSync(path.join(root, `${name}.log`), "a");
            const host = spawn("npx", ["tsx", "src/index.ts", "run", name], {
                cwd: fleetHost,
                env: { ...env, FLEET_RUNTIME_IMAGE: image, FLEET_AGENT_NETWORK: "host" },
                stdio: ["ignore", log, log],
                detached: true,
            });
            running.push(host);
            return host;
        },
        stop() {
            for (const host of running) {
                try {
                    process.kill(-host.pid, "SIGTERM");
                } catch {
                    //-- already ended
                }
            }
        },
    };
};

//-- an agent's container: its log, and removed at the end
export const agentLog = (agentId) => spawnSync("docker", ["logs", `fleet-agent-${agentId}`], { encoding: "utf8", maxBuffer: 64 * 1024 * 1024 }).stdout + "";
export const removeAgent = (agentId) => spawnSync("docker", ["rm", "-f", `fleet-agent-${agentId}`], { encoding: "utf8" });
