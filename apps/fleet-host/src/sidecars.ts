import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { promisify } from "node:util";

import type { Logger } from "./log.js";
import { VERSION } from "./version.js";

const run = promisify(execFile);

//-- Local MCP servers (design/connectors-plan.md §6.5): first-party signed images, one per agent and connector, run in
//-- the agent container's network namespace so only that agent reaches them (at 127.0.0.1:<port>/mcp). Nothing here
//-- knows any server: the image, its digest, its port and what it may touch come from the platform's catalog, for a
//-- connector the platform offers this agent (asked with the agent's own session, not taken from the runtime's word).
//--   FLEET_IMAGE_KEY   the release public key (cosign) every sidecar image is verified with; required outside
//--                     development (FLEET_HOST_DEV=1, where a local build without a digest may run)

export interface SidecarImage {
    image: string;
    digest: string;
    port: number;
    workspace: string;
    credentialEnv?: string;
}

interface OfferedConnector {
    id: string;
    transport?: string;
    image?: SidecarImage;
}

export interface SidecarDeps {
    apiUrl: string;
    log: Logger;
    docker?: string;
    cosign?: string;
    imageKey?: string;
    dev: boolean;
    agentContainer: (agentId: string) => string;
    agentVolume: (agentId: string) => string;
    fetchFn?: typeof fetch;
}

const DIGEST = /^sha256:[a-f0-9]{64}$/;
const FIRST_PORT = 8800;

export class Sidecars {
    //-- what each running sidecar was started with (in memory: after a restart, a request recreates it)
    private readonly started = new Map<string, { credential: string; ref: string; port: number; agentStartedAt: string }>();
    private readonly verified = new Set<string>();

    constructor(private readonly deps: SidecarDeps) {}

    private get docker() {
        return this.deps.docker || "docker";
    }

    name(agentId: string, connectorId: string) {
        return `fleet-mcp-${agentId}-${connectorId}`;
    }

    private async offered(token: string): Promise<OfferedConnector[]> {
        const response = await (this.deps.fetchFn || fetch)(`${this.deps.apiUrl.replace(/\/+$/, "")}/agent-runtime/connectors`, {
            headers: { authorization: `Bearer ${token}`, "user-agent": `fleet-host/${VERSION}` },
            signal: AbortSignal.timeout(15_000),
        });
        if (!response.ok) throw new Error(`The platform didn't list this agent's connectors (${response.status})`);
        const body = (await response.json()) as { connectors?: OfferedConnector[] };
        return body.connectors || [];
    }

    //-- the image reference to run: by digest, verified with the release key; a digestless local build in development only
    private async imageRef(image: SidecarImage) {
        if (!image.digest) {
            if (!this.deps.dev) throw new Error("This connector's image has no published digest yet");
            return image.image;
        }
        if (!DIGEST.test(image.digest)) throw new Error("Invalid image digest");
        const ref = `${image.image}@${image.digest}`;
        if (this.verified.has(ref)) return ref;
        if (this.deps.imageKey) {
            await run(this.deps.cosign || "cosign", ["verify", "--key", this.deps.imageKey, ref], { timeout: 120_000 }).catch((error: Error) => {
                throw new Error(`The image's signature didn't verify: ${error.message.split("\n")[0]}`);
            });
        } else if (!this.deps.dev) {
            throw new Error("No release key to verify connector images with (FLEET_IMAGE_KEY)");
        }
        this.verified.add(ref);
        return ref;
    }

    private async inspect(container: string, format: string) {
        return await run(this.docker, ["inspect", "-f", format, container]).then(
            (result) => result.stdout.trim(),
            () => undefined,
        );
    }

    //-- sidecars as docker sees them, of one agent or all (labels survive a fleet-host restart)
    private async list(agentId?: string) {
        const { stdout } = await run(this.docker, ["ps", "-a", "--filter", "label=fleet.sidecar=1", ...(agentId ? ["--filter", `label=fleet.agent=${agentId}`] : []), "--format", '{{.Names}}\t{{.Label "fleet.connector"}}\t{{.Label "fleet.port"}}']);
        return stdout
            .split("\n")
            .filter(Boolean)
            .map((line) => {
                const [name, connectorId, port] = line.split("\t");
                return { name, connectorId, port: Number(port) };
            });
    }

    private async remove(name: string) {
        this.started.delete(name);
        await run(this.docker, ["rm", "-f", name]).catch(() => undefined);
    }

    //-- start (or keep) the sidecar for a connector the agent connected; its credential only ever goes in the container's
    //-- environment, passed through docker's own environment (never on a command line)
    async start(agentId: string, token: string, body: { connectorId?: unknown; credential?: unknown }) {
        const connectorId = typeof body.connectorId === "string" ? body.connectorId : "";
        const credential = typeof body.credential === "string" ? body.credential : "";
        const connector = (await this.offered(token)).find((item) => item.id === connectorId);
        if (!connector || connector.transport !== "LOCAL" || !connector.image) throw new Error("This connector isn't a local one offered to this agent");
        const image = connector.image;
        if (image.credentialEnv && !credential) throw new Error("This connector's server needs the agent's credential");
        const ref = await this.imageRef(image);
        const name = this.name(agentId, connectorId);
        const agentContainer = this.deps.agentContainer(agentId);
        const agentStartedAt = await this.inspect(agentContainer, "{{.State.StartedAt}}");
        if (!agentStartedAt) throw new Error("The agent's container isn't running");

        const fingerprint = createHash("sha256").update(credential).digest("base64url");
        const known = this.started.get(name);
        const running = (await this.inspect(name, "{{.State.Running}}")) === "true";
        //-- the same image and credential, in the agent's current namespace: keep it
        if (known && running && known.ref === ref && known.credential === fingerprint && known.agentStartedAt === agentStartedAt) {
            return { url: `http://127.0.0.1:${known.port}/mcp`, started: false };
        }
        await this.remove(name);

        //-- unique on the whole machine: agents on the host network (development) share one namespace
        const taken = new Set((await this.list()).map((item) => item.port));
        let port = FIRST_PORT;
        while (taken.has(port)) port++;

        const args = [
            "run",
            "-d",
            "--name",
            name,
            "--label",
            "fleet.sidecar=1",
            "--label",
            `fleet.agent=${agentId}`,
            "--label",
            `fleet.connector=${connectorId}`,
            "--label",
            `fleet.port=${port}`,
            //-- only the agent reaches it; it reaches nothing of the agent's but what is mounted below
            "--network",
            `container:${agentContainer}`,
            "--memory",
            "512m",
            "--cpus",
            "1",
            "--pids-limit",
            "256",
            "--cap-drop",
            "ALL",
            "--security-opt",
            "no-new-privileges",
            "--read-only",
            "--tmpfs",
            "/tmp",
            "-e",
            `FLEET_MCP_PORT=${port}`,
        ];
        const env: NodeJS.ProcessEnv = { ...process.env };
        if (image.credentialEnv) {
            if (!/^[A-Z][A-Z0-9_]{0,63}$/.test(image.credentialEnv)) throw new Error("Invalid credential variable");
            args.push("-e", image.credentialEnv, "-e", `FLEET_MCP_ENV=${image.credentialEnv}`);
            env[image.credentialEnv] = credential;
        }
        //-- the agent's work directory only (never its memory or secret store), at the path the agent uses
        if (image.workspace === "READ" || image.workspace === "READ_WRITE") {
            await run(this.docker, ["exec", agentContainer, "mkdir", "-p", "/fleet/work"]);
            args.push("--mount", `type=volume,src=${this.deps.agentVolume(agentId)},dst=/fleet/work,volume-subpath=work${image.workspace === "READ" ? ",readonly" : ""}`);
        }
        args.push(ref);
        await run(this.docker, args, { env });
        this.started.set(name, { credential: fingerprint, ref, port, agentStartedAt });
        this.deps.log.info(`started connector ${connectorId}'s server for agent ${agentId} (${ref})`);
        //-- just started: the runtime waits until it answers before a run uses it
        return { url: `http://127.0.0.1:${port}/mcp`, started: true };
    }

    //-- after each heartbeat: a sidecar whose connector is no longer offered (paused, removed, unassigned, access taken
    //-- away) or whose image changed is stopped; the runtime asks again at its next sync if it still may
    async reconcile(agentId: string, token: () => Promise<string>) {
        const sidecars = await this.list(agentId);
        if (!sidecars.length) return;
        const offered = await this.offered(await token());
        for (const sidecar of sidecars) {
            const connector = offered.find((item) => item.id === sidecar.connectorId);
            const known = this.started.get(sidecar.name);
            const stale = !connector?.image || connector.transport !== "LOCAL" || (known && connector.image.digest && !known.ref.endsWith(connector.image.digest));
            if (stale) {
                await this.remove(sidecar.name);
                this.deps.log.info(`stopped connector ${sidecar.connectorId}'s server for agent ${agentId}`);
            }
        }
    }

    async stopAgent(agentId: string) {
        for (const sidecar of await this.list(agentId).catch(() => [])) await this.remove(sidecar.name);
    }
}
