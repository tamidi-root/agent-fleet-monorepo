import { execFile } from "node:child_process";
import path from "node:path";
import { promisify } from "node:util";

import type { AgentKeyStore, PlatformAgent, TenantKeyPin } from "./agent-keys.js";
import type { HostApi } from "./api.js";
import type { ChatStore } from "./chat/store.js";
import { KeySocket } from "./key-socket.js";
import type { Logger } from "./log.js";

const run = promisify(execFile);

//-- The agents a computer runs (design/agent-runtime-plan.md §1): for each agent whose key the owner confirmed, a key
//-- socket and the runtime container; both go when the agent leaves. The container gets the socket directory and its
//-- own volume, nothing else from the host.
//--   FLEET_RUNTIME_IMAGE        the runtime image, overriding the one the platform names (development: a local build);
//--                              with neither, fleet-runtime:local
//-- The platform names a published tag (staging, stable): fleet-host pulls it in the background, looks for a newer one
//-- every PULL_EVERY_MS, and recreates the agents' containers on a new one (their volumes stay; work in progress comes
//-- back after its lease).
//--   FLEET_AGENT_NETWORK        docker network for agent containers (default bridge; "host" in development)
//--   FLEET_HOST_CONTAINERS=off  keys and sockets only, no containers (tests, a runtime started by hand)
const PULL_EVERY_MS = 10 * 60_000;
//-- the label CI puts on the runtime image (deploy-agent-runtime.yml): an old one keeps it after a newer pull takes its tag
export const RUNTIME_LABEL = "org.opencontainers.image.description=Agent Fleet agent runtime";

export class AgentHost {
    private readonly sockets = new Map<string, KeySocket>();
    private runtimeImage?: string;
    private pulling?: Promise<void>;
    private pulledAt = 0;
    private cleanedAt = 0;
    private readonly sessions = new Map<string, { token: string; expiresAt: number }>();
    private hostToken = "";

    constructor(
        private readonly deps: {
            api: HostApi;
            apiUrl: string;
            computerId: string;
            tenantKey: TenantKeyPin;
            store: AgentKeyStore;
            runDir: string;
            chat?: ChatStore;
            log: Logger;
            docker?: string;
            image?: string;
            network?: string;
            containers?: boolean;
        },
    ) {}

    volumeName(agentId: string) {
        return `fleet-agent-${agentId}`;
    }

    private get docker() {
        return this.deps.docker || "docker";
    }

    containerName(agentId: string) {
        return `fleet-agent-${agentId}`;
    }

    socketDir(agentId: string) {
        return path.join(this.deps.runDir, agentId);
    }

    //-- the agent's platform session, fetched with the computer's session and renewed before it ends
    private async session(agentId: string) {
        const cached = this.sessions.get(agentId);
        if (cached && cached.expiresAt - Date.now() > 2 * 60_000) return cached;
        const fresh = await this.deps.api.agentSession(this.hostToken, agentId);
        this.sessions.set(agentId, fresh);
        return fresh;
    }

    private get image() {
        return this.deps.image || this.runtimeImage || "fleet-runtime:local";
    }

    //-- a published image (a registry path) is pulled in the background, never blocking the heartbeats
    private follow() {
        const image = this.image;
        if (!image.includes("/") || this.pulling || Date.now() - this.pulledAt < PULL_EVERY_MS) return;
        this.pulling = run(this.docker, ["pull", "-q", image], { timeout: 30 * 60_000 })
            .then(() => {
                this.pulledAt = Date.now();
            })
            .catch((error: Error) => {
                this.pulledAt = Date.now() - PULL_EVERY_MS + 60_000; //-- try again in a minute
                this.deps.log.warn(`couldn't pull ${image}: ${error.message.split("\n")[0]}`);
            })
            .finally(() => {
                this.pulling = undefined;
            });
    }

    //-- Old runtimes, once no container runs them: a newer pull leaves the previous image untagged (a few GB each). Docker
    //-- refuses to remove an image a container uses, so the agents of another fleet-host on the same docker keep theirs.
    private async cleanImages() {
        if (!this.image.includes("/") || Date.now() - this.cleanedAt < PULL_EVERY_MS) return;
        this.cleanedAt = Date.now();
        const listed = await run(this.docker, ["image", "ls", "-q", "--no-trunc", "--filter", "dangling=true", "--filter", `label=${RUNTIME_LABEL}`]).then(
            (result) => result.stdout,
            () => "",
        );
        for (const id of new Set(listed.split("\n").map((line) => line.trim()).filter(Boolean))) {
            await run(this.docker, ["image", "rm", id]).then(
                () => this.deps.log.info(`removed an old runtime image (${id.replace(/^sha256:/, "").slice(0, 12)})`),
                () => undefined,
            );
        }
    }

    private async imageId(ref: string) {
        return await run(this.docker, ["image", "inspect", "-f", "{{.Id}}", ref]).then(
            (result) => result.stdout.trim(),
            () => undefined,
        );
    }

    private async ensureContainer(agentId: string): Promise<void> {
        const name = this.containerName(agentId);
        const image = await this.imageId(this.image);
        //-- not here yet: the pull is under way (a published image) or it was never built (development)
        if (!image) {
            if (!this.image.includes("/")) throw new Error(`the runtime image ${this.image} isn't on this computer`);
            return;
        }
        const [state, running] = await run(this.docker, ["inspect", "-f", "{{.State.Running}} {{.Image}}", name]).then(
            (result) => result.stdout.trim().split(" "),
            () => ["missing", ""],
        );
        //-- a newer runtime: the container is recreated on it (its volume stays)
        if (state !== "missing" && running !== image) {
            await run(this.docker, ["rm", "-f", name]);
            this.deps.log.info(`updating the runtime of agent ${agentId}`);
            return await this.ensureContainer(agentId);
        }
        if (state === "true") return;
        if (state === "false") {
            await run(this.docker, ["start", name]);
            this.deps.log.info(`started the runtime of agent ${agentId}`);
            return;
        }
        await run(this.docker, [
            "run",
            "-d",
            "--name",
            name,
            "--restart",
            "unless-stopped",
            "--network",
            this.deps.network || "bridge",
            "-v",
            `${this.volumeName(agentId)}:/fleet`,
            "-v",
            `${this.socketDir(agentId)}:/run/fleet`,
            "-e",
            `FLEET_API=${this.deps.apiUrl}`,
            "-e",
            `FLEET_AGENT_ID=${agentId}`,
            "-e",
            "FLEET_SOCKET=/run/fleet/keys.sock",
            this.image,
        ]);
        this.deps.log.info(`created the runtime container of agent ${agentId}`);
    }

    //-- after each heartbeat
    async sync(agents: PlatformAgent[], hostToken: string, runtimeImage?: string) {
        this.hostToken = hostToken;
        if (runtimeImage && runtimeImage !== this.runtimeImage) this.pulledAt = 0;
        this.runtimeImage = runtimeImage;
        if (this.deps.containers !== false) this.follow();
        const ready = agents.filter((agent) => this.deps.store.read(agent.agentId)?.endorsed).map((agent) => agent.agentId);

        for (const [agentId, socket] of this.sockets) {
            if (ready.includes(agentId)) continue;
            await socket.stop();
            this.sockets.delete(agentId);
            this.sessions.delete(agentId);
            this.deps.chat?.forget(agentId);
            if (this.deps.containers !== false) await run(this.docker, ["rm", "-f", this.containerName(agentId)]).catch(() => undefined);
            this.deps.log.info(`stopped agent ${agentId} on this computer`);
        }

        for (const agentId of ready) {
            if (!this.sockets.has(agentId)) {
                const socket = new KeySocket(path.join(this.socketDir(agentId), "keys.sock"), {
                    agentId,
                    computerId: this.deps.computerId,
                    tenantKey: this.deps.tenantKey,
                    store: this.deps.store,
                    session: () => this.session(agentId),
                    ...(this.deps.chat && { chat: this.deps.chat }),
                    log: this.deps.log,
                });
                await socket.start();
                this.sockets.set(agentId, socket);
                this.deps.log.info(`key socket ready for agent ${agentId}`);
            }
            if (this.deps.containers !== false) {
                await this.ensureContainer(agentId).catch((error) => this.deps.log.warn(`agent ${agentId}'s runtime: ${(error as Error).message}`));
            }
        }
        if (this.deps.containers !== false) await this.cleanImages();
    }

    async stop() {
        for (const socket of this.sockets.values()) await socket.stop();
        this.sockets.clear();
    }
}
