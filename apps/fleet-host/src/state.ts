import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import path from "node:path";

import type { TenantKeyPin } from "./agent-keys.js";
import { currentOs, type Os, stateRoot } from "./platform.js";

//-- One directory per computer registered on this machine: <root>/<name>/{config.json, key.pem, agents/, removed, logs/}.
//-- Private keys (the computer's, and its agents' in agents/) never leave it. Cleanup removes the directory, the
//-- `removed` marker last.
export interface InstanceConfig {
    name: string;
    computerId: string;
    api: string;
    registeredAt: number;
    //-- the company key pinned at registration (--tenant-key), with its public halves once checked against it
    tenantKey: TenantKeyPin;
}

export class InstanceState {
    readonly dir: string;

    constructor(
        readonly name: string,
        readonly os: Os = currentOs(),
        root = stateRoot(os),
    ) {
        this.dir = path.join(root, name);
    }

    get configFile() {
        return path.join(this.dir, "config.json");
    }

    get keyFile() {
        return path.join(this.dir, "key.pem");
    }

    //-- the computer's X25519 key: agent keys are sealed to it by the owner's browser
    get encryptionKeyFile() {
        return path.join(this.dir, "encryption-key.pem");
    }

    get agentKeysDir() {
        return path.join(this.dir, "agents");
    }

    //-- one directory per agent holding its key socket, mounted into that agent's container only
    get runDir() {
        return path.join(this.dir, "run");
    }

    get markerFile() {
        return path.join(this.dir, "removed");
    }

    get logDir() {
        return path.join(this.dir, "logs");
    }

    exists() {
        return existsSync(this.dir);
    }

    //-- the directory, readable by root / SYSTEM and Administrators only
    create() {
        mkdirSync(this.logDir, { recursive: true, mode: 0o700 });
        if (this.os === "win32") {
            try {
                execFileSync("icacls", [this.dir, "/inheritance:r", "/grant:r", "*S-1-5-18:(OI)(CI)F", "*S-1-5-32-544:(OI)(CI)F"], { stdio: "ignore", windowsHide: true });
            } catch {
                //-- best effort: ProgramData is already restricted for writes
            }
        }
    }

    writeConfig(config: InstanceConfig) {
        writeFileSync(this.configFile, JSON.stringify(config, null, 2), { mode: 0o600 });
    }

    readConfig(): InstanceConfig {
        if (!existsSync(this.configFile)) {
            throw new Error(`No computer named ${this.name} on this machine`);
        }
        return JSON.parse(readFileSync(this.configFile, "utf8")) as InstanceConfig;
    }

    writeKey(pem: string) {
        writeFileSync(this.keyFile, pem, { mode: 0o600 });
    }

    readKey() {
        return readFileSync(this.keyFile, "utf8");
    }

    writeEncryptionKey(pem: string) {
        writeFileSync(this.encryptionKeyFile, pem, { mode: 0o600 });
    }

    //-- unset for a computer registered before computer keys (it can't run agents: register it again)
    readEncryptionKey() {
        return existsSync(this.encryptionKeyFile) ? readFileSync(this.encryptionKeyFile, "utf8") : undefined;
    }

    isRemoved() {
        return existsSync(this.markerFile);
    }

    markRemoved() {
        if (this.exists()) {
            writeFileSync(this.markerFile, String(Date.now()), { mode: 0o600 });
        }
    }

    clearRemoved() {
        rmSync(this.markerFile, { force: true });
    }

    //-- everything but the marker first, then the marker, then the directory
    remove() {
        if (!this.exists()) {
            return;
        }
        for (const entry of readdirSync(this.dir)) {
            if (entry !== "removed") {
                rmSync(path.join(this.dir, entry), { recursive: true, force: true });
            }
        }
        rmSync(this.markerFile, { force: true });
        rmSync(this.dir, { recursive: true, force: true });
    }
}

//-- the computers registered on this machine
export const listInstances = (os: Os = currentOs(), root = stateRoot(os)) => {
    if (!existsSync(root)) {
        return [];
    }
    return readdirSync(root)
        .filter((entry) => statSync(path.join(root, entry)).isDirectory())
        .sort()
        .map((name) => new InstanceState(name, os, root));
};
