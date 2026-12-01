import { HOST_ERRORS, HOST_HEARTBEAT_MS } from "common/host-protocol";

import { AgentHost } from "./agent-host.js";
import { AgentKeyStore, checkTenantKey, reconcileAgentKeys } from "./agent-keys.js";
import { ApiError, type HostApi, isRetryable } from "./api.js";
import { cleanupLocal, handleRemoval, sleep } from "./lifecycle.js";
import type { Logger } from "./log.js";
import type { ServiceManager } from "./service.js";
import type { InstanceState } from "./state.js";

export interface RunnerDeps {
    api: HostApi;
    service: ServiceManager;
    log: Logger;
    metrics: () => { cpuPct?: number; ramPct?: number; diskUsedGb?: number };
    sleep?: (ms: number) => Promise<void>;
    now?: () => number;
}

//-- sign in again this long before the computer session expires
const RENEW_BEFORE_MS = 2 * 60_000;
const MAX_BACKOFF_MS = 60_000;
//-- an unknown computer is retried slowly, and never wiped: that answer can come from a misconfigured API URL
const UNKNOWN_BACKOFF_MS = 5 * 60_000;

export type RunResult = "removed" | "outdated" | "stopped" | "orphaned";

//-- `fleet-host run <name>`: the computer's service. Signs in with the key, sends heartbeats, and on `removed`
//-- acknowledges and cleans up. Returns when there is nothing left to do (the process then exits 0).
export class Runner {
    private stopped = false;

    constructor(
        private readonly state: InstanceState,
        private readonly deps: RunnerDeps,
    ) {}

    stop() {
        this.stopped = true;
    }

    private get wait() {
        return this.deps.sleep ?? sleep;
    }

    private clock() {
        return (this.deps.now ?? Date.now)();
    }

    async run(): Promise<RunResult> {
        const { log, service } = this.deps;

        //-- the state was removed but the service survived a crash in the middle of cleanup
        if (!this.state.exists()) {
            service.uninstall(this.state.name, true);
            return "orphaned";
        }

        if (this.state.isRemoved()) {
            log.info("removal marker found: finishing the cleanup");
            if (await handleRemoval(this.state, this.deps, true)) {
                return "removed";
            }
        }

        const config = this.state.readConfig();
        const { computerId } = config;
        const key = this.state.readKey();
        const agentKeys = new AgentKeyStore(this.state.agentKeysDir);
        const agentHost = new AgentHost({
            api: this.deps.api,
            apiUrl: config.api,
            computerId,
            tenantKey: config.tenantKey,
            store: agentKeys,
            runDir: this.state.runDir,
            log,
            ...(process.env.FLEET_RUNTIME_IMAGE && { image: process.env.FLEET_RUNTIME_IMAGE }),
            ...(process.env.FLEET_AGENT_NETWORK && { network: process.env.FLEET_AGENT_NETWORK }),
            containers: process.env.FLEET_HOST_CONTAINERS !== "off",
            dev: process.env.FLEET_HOST_DEV === "1",
            ...(process.env.FLEET_IMAGE_KEY && { imageKey: process.env.FLEET_IMAGE_KEY }),
        });
        let backoff = 5_000;

        while (!this.stopped) {
            //-- sign in ----------------------------------------------------------------------------------------
            let session: Awaited<ReturnType<HostApi["signIn"]>>;
            try {
                session = await this.deps.api.signIn(computerId, key, this.clock());
                backoff = 5_000;
            } catch (error) {
                if (error instanceof ApiError && error.errorName === HOST_ERRORS.FLEET_HOST_OUTDATED) {
                    log.error(error.message);
                    return "outdated";
                }
                const unknown = error instanceof ApiError && error.errorName === HOST_ERRORS.UNKNOWN_COMPUTER;
                const delay = unknown ? UNKNOWN_BACKOFF_MS : backoff;
                log.warn(`sign-in failed (${(error as Error).message}); retrying in ${Math.round(delay / 1000)}s`);
                await this.wait(delay);
                if (!unknown) backoff = isRetryable(error) ? Math.min(backoff * 2, MAX_BACKOFF_MS) : MAX_BACKOFF_MS;
                continue;
            }

            if (session.removed) {
                log.info("this computer was removed from the company");
                if (await handleRemoval(this.state, this.deps, true)) return "removed";
                continue;
            }

            if (!session.accessToken) {
                await this.wait(backoff);
                continue;
            }
            log.info("signed in");
            //-- the platform must still serve the company key pinned at registration; otherwise no agent keys are made,
            //-- sent or trusted (a substituted key would let the platform read what agents are sent)
            const keyTrusted = await checkTenantKey(config.tenantKey?.fingerprint ?? "", session.tenantKey);
            if (!keyTrusted) log.error("the platform's company key doesn't match the one pinned at registration: agent keys are on hold");

            //-- heartbeats until the session is close to expiring --------------------------------------------------
            const renewAt = (session.expiresAt ?? this.clock() + 15 * 60_000) - RENEW_BEFORE_MS;
            while (!this.stopped && this.clock() < renewAt) {
                try {
                    const { removed, agents } = await this.deps.api.heartbeat(session.accessToken, this.deps.metrics());
                    if (removed) {
                        log.info("this computer was removed from the company");
                        if (await handleRemoval(this.state, this.deps, true)) return "removed";
                        break;
                    }
                    if (keyTrusted && agents) {
                        const accessToken = session.accessToken;
                        await reconcileAgentKeys(agents, {
                            store: agentKeys,
                            computerId,
                            tenantKey: config.tenantKey,
                            submit: (body) => this.deps.api.submitAgentKey(accessToken, body),
                            log,
                        });
                        await agentHost.sync(agents, accessToken);
                    }
                } catch (error) {
                    log.warn(`heartbeat failed (${(error as Error).message})`);
                    //-- an expired or refused session, or an unknown computer: sign in again
                    if (error instanceof ApiError && error.status < 500 && error.status !== 429) break;
                }
                await this.wait(HOST_HEARTBEAT_MS);
            }
        }

        await agentHost.stop();
        return "stopped";
    }
}

export { cleanupLocal };
