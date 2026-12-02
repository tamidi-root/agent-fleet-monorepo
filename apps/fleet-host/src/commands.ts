import { HOST_ERRORS } from "common/host-protocol";

import { computerKeyProof } from "common/key-ids";

import { AgentKeyStore, checkTenantKey } from "./agent-keys.js";
import { ApiError, HostApi } from "./api.js";
import { detectFacts, MetricsSampler } from "./facts.js";
import { generateComputerKey, generateEncryptionKey } from "./keys.js";
import { cleanupLocal, handleRemoval } from "./lifecycle.js";
import { consoleLogger, FileLogger } from "./log.js";
import { currentOs, requireAdmin, selfCommand } from "./platform.js";
import { Runner } from "./runner.js";
import { serviceManager } from "./service.js";
import { InstanceState, listInstances } from "./state.js";
import { Updater } from "./updater.js";
import { VERSION } from "./version.js";

//-- `fleet-host register --token <t> --tenant-key <fingerprint> --secret <hex> [--api <url>]`: one registration = one computer
//-- (docs/computer-registration.md §7). The company key comes from the platform and must match the fingerprint the
//-- owner's browser put in the command: otherwise nothing is registered (design/encryption-plan.md §2).
export const register = async (token: string, apiUrl: string, tenantKey: string, secret: string) => {
    const os = currentOs();
    //-- development: no root, no service; state under FLEET_HOST_ROOT and `fleet-host run <name>` in a terminal
    const dev = process.env.FLEET_HOST_DEV === "1";
    if (!dev) requireAdmin(os);
    const api = new HostApi(apiUrl);
    const service = serviceManager(os);

    //-- everything that can be checked locally is checked before the token is used up
    const unavailable = dev ? undefined : service.unavailable();
    if (unavailable) {
        throw new Error(`${unavailable}. Nothing was registered; the token still works.`);
    }

    //-- the name chosen in the console, and the company key to check against the pinned fingerprint
    const preview = await api.preview(token);
    const { name } = preview;
    if (!preview.tenantKey || !(await checkTenantKey(tenantKey, preview.tenantKey))) {
        throw new Error("The company key from the platform doesn't match --tenant-key. Nothing was registered; check the command in Settings → Computers.");
    }
    const state = new InstanceState(name, os);
    if (state.exists()) {
        throw new Error(`A computer named ${name} is already registered on this machine. To register it again, run: fleet-host unregister ${name}`);
    }

    const facts = detectFacts(os);
    const { privateKeyPem, publicKey } = generateComputerKey();
    //-- the key agent keys are sealed to, proven with the secret from the command (then the secret is dropped: it is
    //-- never written to disk)
    const encryption = generateEncryptionKey();
    const encryptionKeyProof = await computerKeyProof(new Uint8Array(Buffer.from(secret, "hex")), preview.computerId, encryption.publicKey);
    state.create();
    state.writeKey(privateKeyPem);
    state.writeEncryptionKey(encryption.privateKeyPem);

    let computerId: string;
    try {
        ({ computerId } = await api.register(token, publicKey, { encryptionPublicKey: encryption.publicKey, encryptionKeyProof }, facts));
    } catch (error) {
        state.remove();
        throw error;
    }
    state.writeConfig({ name, computerId, api: apiUrl, registeredAt: Date.now(), tenantKey: preview.tenantKey });

    const spec = [facts.cores && `${facts.cores} vCPU`, facts.memoryGb && `${facts.memoryGb} GB`, facts.diskTotalGb && `${facts.diskTotalGb} GB disk`].filter(Boolean).join(" · ");
    console.log(`✓ Registered "${name}"${spec ? ` (${spec})` : ""}`);

    if (dev) {
        console.log(`Development mode: no service installed. Run it with: FLEET_HOST_DEV=1 fleet-host run ${name}`);
        return;
    }
    try {
        service.install(name, selfCommand(), state.logDir);
    } catch (error) {
        throw new Error(
            `Registered, but the ${service.kind} service could not start: ${(error as Error).message}\n` +
                `Remove ${name} in Settings → Computers, run: fleet-host cleanup ${name}, then add it again.`,
        );
    }
    console.log(`✓ Started the fleet-host service for ${name} (${service.kind})`);
    if (!facts.containerRuntime) {
        console.log("! No container runtime (Docker or Podman) found. Install one before giving this computer to an agent.");
    }
    console.log("It now shows as Online · Free in Settings → Computers.");
};

//-- an exit for a restart on a new binary (EX_TEMPFAIL): not 0, which a service leaves down
const UPDATED_EXIT_CODE = 75;

//-- `fleet-host run <name>`: the service process
export const run = async (name: string) => {
    const os = currentOs();
    const state = new InstanceState(name, os);
    const service = serviceManager(os);
    const log = state.exists() ? new FileLogger(state.logDir) : consoleLogger;
    const api = new HostApi(state.exists() ? state.readConfig().api : "http://localhost");
    const sampler = new MetricsSampler(os);

    const updater = new Updater(state.exists() ? state.readConfig().api : "", { log });
    const disabled = updater.disabled();
    if (disabled) log.info(`self-update: ${disabled}`);
    else updater.cleanup();
    const runner = new Runner(state, { api, service, log, metrics: () => sampler.sample(), ...(!disabled && { update: () => updater.update() }) });
    const stop = () => runner.stop();
    process.on("SIGTERM", stop);
    process.on("SIGINT", stop);

    console.log(`fleet-host ${VERSION}: ${name} started`);
    log.info(`fleet-host ${VERSION} started`);
    const result = await runner.run();
    log.info(`stopped: ${result}`);
    console.log(`fleet-host: ${name} stopped (${result})`);
    if (result === "updated") {
        //-- the service starts the new binary: systemd and launchd restart a process that exits with an error; a
        //-- Windows task is started again (its restart covers only a failed start)
        service.restartSoon(name);
        process.exit(UPDATED_EXIT_CODE);
    }
    process.exit(0);
};

//-- `fleet-host status`: the computers on this machine
export const status = async () => {
    const os = currentOs();
    if (process.env.FLEET_HOST_DEV !== "1") requireAdmin(os);
    const service = serviceManager(os);
    const instances = listInstances(os);

    if (!instances.length) {
        console.log("No computers registered on this machine.");
        return;
    }

    for (const state of instances) {
        let detail: string;
        try {
            const config = state.readConfig();
            detail = `${config.computerId} · ${config.api}`;
        } catch {
            detail = "incomplete registration";
        }
        //-- one status: a removed computer's service is still running while it cleans up, so the removal wins
        const status = state.isRemoved() ? "cleaning up" : service.status(state.name);
        console.log(`${state.name}  ${status}  ${detail}`);
        if (!state.readEncryptionKey()) console.log("  registered before computer keys: it can't run agents until it is registered again");
        //-- each agent's key: made by the owner's console, opened here
        for (const key of new AgentKeyStore(state.agentKeysDir).list()) {
            console.log(`  agent ${key.agentId}  key ${key.keyId.slice(0, 12)}…  ${key.endorsed ? "ready" : "not verified"}`);
        }
    }
};

//-- `fleet-host unregister <name>`: like Remove in the console; refused while an agent uses the computer
export const unregister = async (name: string) => {
    const os = currentOs();
    requireAdmin(os);
    const state = new InstanceState(name, os);
    const service = serviceManager(os);
    const config = state.readConfig();
    const api = new HostApi(config.api);
    const deps = { api, service, log: consoleLogger };

    const session = await api.signIn(config.computerId, state.readKey());
    if (!session.removed) {
        try {
            await api.unregister(session.accessToken ?? "");
        } catch (error) {
            if (error instanceof ApiError && error.errorName === HOST_ERRORS.COMPUTER_IN_USE) {
                throw new Error(`${error.message.replace(/ Take it back first\.?$/, "")} Take it back in the console first.`);
            }
            throw error;
        }
    }

    await handleRemoval(state, deps, false);
    console.log(`✓ ${name} was removed and cleaned up from this machine.`);
};

//-- `fleet-host cleanup <name>`: local only, idempotent; for a computer the console already removed or forgot
export const cleanup = (name: string) => {
    const os = currentOs();
    requireAdmin(os);
    cleanupLocal(new InstanceState(name, os), serviceManager(os), false);
    console.log(`✓ Nothing of ${name} is left on this machine.`);
};
