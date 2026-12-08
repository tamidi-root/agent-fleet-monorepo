import { execFileSync } from "node:child_process";
import { createHash, verify } from "node:crypto";
import { chmodSync, closeSync, existsSync, openSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import path from "node:path";
import { isSea } from "node:sea";
import { gunzipSync, inflateRawSync } from "node:zlib";

import type { Logger } from "./log.js";
import { VERSION } from "./version.js";

//-- Self-update (docs/computer-registration.md §6a): fleet-host follows the latest release of its environment for its OS,
//-- the one install.sh installs (get.<domain>/fleet-host/latest-<os>), so a fix lands on every computer without a reinstall. A
//-- release is taken only when its SHA256SUMS carries the release key's signature (the key is built into this binary)
//-- and the new binary runs. The binary is replaced in place; the process then exits and its service starts the new one.
//-- The agents' containers keep running meanwhile.

//-- the release public key (ECDSA P-256), baked in by the build (scripts/build.mjs, from release-key.pub.pem)
declare const __FLEET_HOST_RELEASE_KEY__: string | undefined;
const RELEASE_KEY = typeof __FLEET_HOST_RELEASE_KEY__ === "string" ? __FLEET_HOST_RELEASE_KEY__ : "";

const VERSION_PATTERN = /^\d+\.\d+\.\d+([-.][0-9A-Za-z.-]+)?$/;
//-- another computer's process on this machine is replacing the binary: its lock is left alone this long
const LOCK_STALE_MS = 10 * 60_000;

export interface UpdaterDeps {
    log: Logger;
    fetch?: typeof fetch;
    execPath?: string;
    platform?: NodeJS.Platform;
    arch?: string;
    version?: string;
    releaseKey?: string;
    //-- whether this process is the packaged binary (a run from source never replaces anything)
    packaged?: boolean;
    //-- runs a binary with arguments and returns its output
    run?: (file: string, args: string[]) => string;
}

//-- get.<domain> beside api.<domain>; nothing for a local API
export const releaseBase = (apiUrl: string) => (/^https:\/\/api\./.test(apiUrl) ? apiUrl.replace(/^https:\/\/api\./, "https://get.").replace(/\/+$/, "") : undefined);

//-- the one file of a zip made by scripts/package-release.mjs (stored or deflated, no data descriptor)
export const unzipOne = (zip: Buffer) => {
    if (zip.readUInt32LE(0) !== 0x04034b50) throw new Error("not a zip archive");
    const method = zip.readUInt16LE(8);
    const size = zip.readUInt32LE(18);
    const start = 30 + zip.readUInt16LE(26) + zip.readUInt16LE(28);
    const data = zip.subarray(start, start + size);
    if (method === 0) return Buffer.from(data);
    if (method === 8) return inflateRawSync(data);
    throw new Error(`unsupported zip compression ${method}`);
};

const isPackaged = () => {
    try {
        return isSea();
    } catch {
        return false;
    }
};

export class Updater {
    private readonly base?: string;
    private readonly execPath: string;
    private readonly platform: NodeJS.Platform;
    private readonly arch: string;
    private readonly version: string;
    private readonly releaseKey: string;
    private readonly packaged: boolean;

    constructor(
        apiUrl: string,
        private readonly deps: UpdaterDeps,
    ) {
        this.base = releaseBase(apiUrl);
        this.execPath = deps.execPath ?? process.execPath;
        this.platform = deps.platform ?? process.platform;
        this.arch = deps.arch ?? process.arch;
        this.version = deps.version ?? VERSION;
        this.releaseKey = deps.releaseKey ?? RELEASE_KEY;
        this.packaged = deps.packaged ?? isPackaged();
    }

    //-- why this process doesn't update itself, or nothing when it does
    disabled(): string | undefined {
        if (process.env.FLEET_HOST_AUTO_UPDATE === "off") return "turned off (FLEET_HOST_AUTO_UPDATE=off)";
        if (!this.packaged || this.version.includes("-dev")) return "not a released binary";
        if (!this.base) return "no release site for this API";
        if (!this.releaseKey) return "no release key in this build";
        if (!["linux", "darwin", "win32"].includes(this.platform) || !["x64", "arm64"].includes(this.arch)) return `no releases for ${this.platform}-${this.arch}`;
        return undefined;
    }

    private get windows() {
        return this.platform === "win32";
    }

    //-- linux, darwin or windows: a release may lack an OS whose build failed, so each OS has its own latest
    private get os() {
        return this.windows ? "windows" : this.platform;
    }

    private get archive() {
        return this.windows ? `fleet-host-${this.os}-${this.arch}.zip` : `fleet-host-${this.os}-${this.arch}.gz`;
    }

    private sibling(name: string) {
        return path.join(path.dirname(this.execPath), this.windows ? `${name}.exe` : name);
    }

    private run(file: string, args: string[]) {
        return (this.deps.run ?? ((command, commandArgs) => execFileSync(command, commandArgs, { encoding: "utf8", timeout: 30_000, windowsHide: true })))(file, args);
    }

    private async get(url: string) {
        const response = await (this.deps.fetch ?? fetch)(url, { signal: AbortSignal.timeout(120_000) });
        if (!response.ok) throw new Error(`${url}: HTTP ${response.status}`);
        return Buffer.from(await response.arrayBuffer());
    }

    //-- what the binary on disk is now (another computer's process may have replaced it already)
    private installedVersion() {
        try {
            return this.run(this.execPath, ["--version"]).trim();
        } catch {
            return undefined;
        }
    }

    //-- what is left of the last update (Windows can't delete a running binary, only move it aside)
    cleanup() {
        if (this.windows) rmSync(this.sibling(".fleet-host.old"), { force: true });
    }

    //-- true when this process should restart: a newer binary is in place
    async update(): Promise<boolean> {
        if (this.disabled()) return false;
        const { log } = this.deps;
        const latest = (await this.get(`${this.base}/fleet-host/latest-${this.os}`)).toString("utf8").trim();
        if (!VERSION_PATTERN.test(latest)) throw new Error(`the latest release is not a version: ${latest.slice(0, 40)}`);
        if (latest === this.version) return false;
        if (this.installedVersion() === latest) {
            log.info(`fleet-host ${latest} is already installed: restarting on it`);
            return true;
        }

        const lock = this.sibling(".fleet-host.update.lock");
        if (!this.takeLock(lock)) return false;
        try {
            log.info(`updating fleet-host ${this.version} → ${latest}`);
            const release = `${this.base}/fleet-host/${latest}`;
            const [sums, signature, archive] = await Promise.all([this.get(`${release}/SHA256SUMS`), this.get(`${release}/SHA256SUMS.sig`), this.get(`${release}/${this.archive}`)]);
            if (!verify("sha256", sums, this.releaseKey, signature)) throw new Error("the release signature does not match; nothing was changed");
            const expected = sums
                .toString("utf8")
                .split("\n")
                .map((line) => line.trim().split(/\s+\*?/))
                .find(([, file]) => file === this.archive)?.[0];
            const actual = createHash("sha256").update(archive).digest("hex");
            if (!expected || expected !== actual) throw new Error("the download does not match its checksum; nothing was changed");
            const binary = this.windows ? unzipOne(archive) : gunzipSync(archive);

            const next = this.sibling(".fleet-host.new");
            writeFileSync(next, binary, { mode: 0o755 });
            chmodSync(next, 0o755);
            const reported = (() => {
                try {
                    return this.run(next, ["--version"]).trim();
                } catch (error) {
                    return `(${(error as Error).message.split("\n")[0]})`;
                }
            })();
            if (reported !== latest) {
                rmSync(next, { force: true });
                throw new Error(`the new binary does not run on this machine (it says ${reported}); nothing was changed`);
            }
            //-- a rename in the same directory: the running binary keeps working until the new one is in place
            if (this.windows) {
                const old = this.sibling(".fleet-host.old");
                rmSync(old, { force: true });
                renameSync(this.execPath, old);
                renameSync(next, this.execPath);
            } else {
                renameSync(next, this.execPath);
            }
            log.info(`fleet-host ${latest} installed: restarting on it`);
            return true;
        } finally {
            rmSync(lock, { force: true });
        }
    }

    private takeLock(lock: string) {
        for (let attempt = 0; attempt < 2; attempt++) {
            try {
                closeSync(openSync(lock, "wx"));
                return true;
            } catch (error) {
                if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
                const age = existsSync(lock) ? Date.now() - statSync(lock).mtimeMs : 0;
                if (age < LOCK_STALE_MS) return false;
                rmSync(lock, { force: true });
            }
        }
        return false;
    }
}
