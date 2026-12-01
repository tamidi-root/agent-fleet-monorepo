import { execFile } from "node:child_process";
import path from "node:path";
import { promisify } from "node:util";

import type { AgentKeyStore, PlatformAgent, TenantKeyPin } from "./agent-keys.js";
import type { HostApi } from "./api.js";
import { KeySocket } from "./key-socket.js";
import type { Logger } from "./log.js";
import { Sidecars } from "./sidecars.js";

const run = promisify(execFile);

//-- The agents a computer runs (design/agent-runtime-plan.md §1): for each agent whose key the owner confirmed, a key
//-- socket and the runtime container; both go when the agent leaves. The container gets the socket directory and its
//-- own volume, nothing else from the host.
//--   FLEET_RUNTIME_IMAGE        the runtime image (default fleet-runtime:local until releases are published, §10)
//--   FLEET_AGENT_NETWORK        docker network for agent containers (default bridge; "host" in development)
//--   FLEET_HOST_CONTAINERS=off  keys and sockets only, no containers (tests, a runtime started by hand)
export class AgentHost {
    private readonly sockets = new Map<string, KeySocket>();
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
            log: Logger;
            docker?: string;
            image?: string;
            network?: string;
            containers?: boolean;
            dev?: boolean;
            imageKey?: string;
        },
    ) {
        this.sidecars = new Sidecars({
            apiUrl: deps.apiUrl,
            log: deps.log,
            ...(deps.docker && { docker: deps.docker }),
            ...(deps.imageKey && { imageKey: deps.imageKey }),
            dev: !!deps.dev,
            agentContainer: (agentId) => this.containerName(agentId),
            agentVolume: (agentId) => this.volumeName(agentId),
        });
    }

    private readonly sidecars: Sidecars;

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

    private async ensureContainer(agentId: string) {
        const name = this.containerName(agentId);
        const state = await run(this.docker, ["inspect", "-f", "{{.State.Running}}", name]).then(
            (result) => result.stdout.trim(),
            () => "missing",
        );
        if (state === "true") return;
        //-- its sidecars were in the old network namespace: they go, and the runtime asks for them again
        await this.sidecars.stopAgent(agentId);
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
            this.deps.image || "fleet-runtime:local",
        ]);
        this.deps.log.info(`created the runtime container of agent ${agentId}`);
    }

    //-- after each heartbeat
    async sync(agents: PlatformAgent[], hostToken: string) {
        this.hostToken = hostToken;
        const ready = agents.filter((agent) => this.deps.store.read(agent.agentId)?.endorsed).map((agent) => agent.agentId);

        for (const [agentId, socket] of this.sockets) {
            if (ready.includes(agentId)) continue;
            await socket.stop();
            this.sockets.delete(agentId);
            this.sessions.delete(agentId);
            if (this.deps.containers !== false) {
                await this.sidecars.stopAgent(agentId);
                await run(this.docker, ["rm", "-f", this.containerName(agentId)]).catch(() => undefined);
            }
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
                    log: this.deps.log,
                    ...(this.deps.containers !== false && { sidecar: async (body) => await this.sidecars.start(agentId, (await this.session(agentId)).token, body) }),
                });
                await socket.start();
                this.sockets.set(agentId, socket);
                this.deps.log.info(`key socket ready for agent ${agentId}`);
            }
            if (this.deps.containers !== false) {
                await this.ensureContainer(agentId).catch((error) => this.deps.log.warn(`agent ${agentId}'s runtime: ${(error as Error).message}`));
                await this.sidecars.reconcile(agentId, async () => (await this.session(agentId)).token).catch((error) => this.deps.log.warn(`agent ${agentId}'s connector servers: ${(error as Error).message}`));
            }
        }
    }

    async stop() {
        for (const socket of this.sockets.values()) await socket.stop();
        this.sockets.clear();
    }
}
