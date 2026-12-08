import { createHash, generateKeyPairSync, sign } from "node:crypto";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { crc32, deflateRawSync, gzipSync } from "node:zlib";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import type { Logger } from "../src/log.js";
import { releaseBase, unzipOne, Updater } from "../src/updater.js";

const silent: Logger = { info: () => undefined, warn: () => undefined, error: () => undefined };
const keys = generateKeyPairSync("ec", { namedCurve: "prime256v1" });
const RELEASE_KEY = keys.publicKey.export({ type: "spki", format: "pem" }).toString();
const BASE = "https://get.staging.example.com";

//-- a zip of one deflated file, as scripts/package-release.mjs makes it
const zipOne = (name: string, data: Buffer) => {
    const nameBytes = Buffer.from(name);
    const compressed = deflateRawSync(data);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(8, 8);
    local.writeUInt32LE(crc32(data), 14);
    local.writeUInt32LE(compressed.length, 18);
    local.writeUInt32LE(data.length, 22);
    local.writeUInt16LE(nameBytes.length, 26);
    return Buffer.concat([local, nameBytes, compressed]);
};

//-- a release site: latest, and the release's files (signed with `signer`)
const site = (latest: string, binary: Buffer, options: { windows?: boolean; signer?: typeof keys.privateKey } = {}) => {
    const archive = options.windows ? "fleet-host-windows-x64.zip" : "fleet-host-linux-x64.gz";
    const packed = options.windows ? zipOne("fleet-host.exe", binary) : gzipSync(binary);
    const sums = Buffer.from(`${createHash("sha256").update(packed).digest("hex")}  ${archive}\n`);
    const files: Record<string, Buffer> = {
        [`${BASE}/fleet-host/latest-${options.windows ? "windows" : "linux"}`]: Buffer.from(`${latest}\n`),
        [`${BASE}/fleet-host/${latest}/SHA256SUMS`]: sums,
        [`${BASE}/fleet-host/${latest}/SHA256SUMS.sig`]: sign("sha256", sums, options.signer ?? keys.privateKey),
        [`${BASE}/fleet-host/${latest}/${archive}`]: packed,
    };
    const fetched: string[] = [];
    const fake = (async (url: string | URL | Request) => {
        fetched.push(String(url));
        const body = files[String(url)];
        return new Response(body ? new Uint8Array(body) : "missing", { status: body ? 200 : 404 });
    }) as typeof fetch;
    return { fetch: fake, fetched };
};

let dir: string;
let execPath: string;
//-- a "binary" is a text file that says its version; running it reads that
const runVersion = (file: string) => {
    const text = readFileSync(file, "utf8");
    if (!text.startsWith("fleet-host ")) throw new Error("exec format error");
    return `${text.slice("fleet-host ".length)}\n`;
};

beforeEach(() => {
    dir = mkdtempSync(path.join(os.tmpdir(), "fleet-host-update-"));
    execPath = path.join(dir, "fleet-host");
    writeFileSync(execPath, "fleet-host 0.1.0-staging.aaa");
});

afterEach(() => rmSync(dir, { recursive: true, force: true }));

const updater = (fake: typeof fetch, overrides: Partial<ConstructorParameters<typeof Updater>[1]> = {}) =>
    new Updater("https://api.staging.example.com", {
        log: silent,
        fetch: fake,
        execPath,
        platform: "linux",
        arch: "x64",
        version: "0.1.0-staging.aaa",
        releaseKey: RELEASE_KEY,
        packaged: true,
        run: (file) => runVersion(file),
        ...overrides,
    });

describe("self-update", () => {
    it("follows the release site beside the API, and only as a released binary", () => {
        expect(releaseBase("https://api.agents.example.com/")).toBe("https://get.agents.example.com");
        expect(releaseBase("http://localhost:4000")).toBeUndefined();
        expect(updater(site("x", Buffer.from("")).fetch, { packaged: false }).disabled()).toBe("not a released binary");
        expect(updater(site("x", Buffer.from("")).fetch, { version: "0.1.0-dev" }).disabled()).toBe("not a released binary");
        expect(updater(site("x", Buffer.from("")).fetch).disabled()).toBeUndefined();
    });

    it("installs a newer signed release in place of the running binary", async () => {
        const release = site("0.1.0-staging.bbb", Buffer.from("fleet-host 0.1.0-staging.bbb"));
        expect(await updater(release.fetch).update()).toBe(true);
        expect(readFileSync(execPath, "utf8")).toBe("fleet-host 0.1.0-staging.bbb");
        expect(existsSync(path.join(dir, ".fleet-host.update.lock"))).toBe(false);
    });

    it("does nothing on the latest release", async () => {
        const release = site("0.1.0-staging.aaa", Buffer.from("fleet-host 0.1.0-staging.aaa"));
        expect(await updater(release.fetch).update()).toBe(false);
        expect(release.fetched).toEqual([`${BASE}/fleet-host/latest-linux`]);
    });

    it("refuses a release not signed with the release key", async () => {
        const other = generateKeyPairSync("ec", { namedCurve: "prime256v1" });
        const release = site("0.1.0-staging.bbb", Buffer.from("fleet-host 0.1.0-staging.bbb"), { signer: other.privateKey });
        await expect(updater(release.fetch).update()).rejects.toThrow("signature");
        expect(readFileSync(execPath, "utf8")).toBe("fleet-host 0.1.0-staging.aaa");
    });

    it("keeps the running binary when the new one doesn't run here", async () => {
        const release = site("0.1.0-staging.bbb", Buffer.from("\u007fELF broken"));
        await expect(updater(release.fetch).update()).rejects.toThrow("does not run");
        expect(readFileSync(execPath, "utf8")).toBe("fleet-host 0.1.0-staging.aaa");
        expect(existsSync(path.join(dir, ".fleet-host.new"))).toBe(false);
    });

    it("another computer on this machine already updated the binary: just restart on it", async () => {
        writeFileSync(execPath, "fleet-host 0.1.0-staging.bbb");
        const release = site("0.1.0-staging.bbb", Buffer.from("fleet-host 0.1.0-staging.bbb"));
        expect(await updater(release.fetch).update()).toBe(true);
        expect(release.fetched).toEqual([`${BASE}/fleet-host/latest-linux`]);
    });

    it("waits while another computer's process is updating", async () => {
        writeFileSync(path.join(dir, ".fleet-host.update.lock"), "");
        const release = site("0.1.0-staging.bbb", Buffer.from("fleet-host 0.1.0-staging.bbb"));
        expect(await updater(release.fetch).update()).toBe(false);
        expect(readFileSync(execPath, "utf8")).toBe("fleet-host 0.1.0-staging.aaa");
    });

    it("on Windows: the zip's binary, the running one moved aside (removed at the next start)", async () => {
        execPath = path.join(dir, "fleet-host.exe");
        writeFileSync(execPath, "fleet-host 0.1.0-staging.aaa");
        const release = site("0.1.0-staging.bbb", Buffer.from("fleet-host 0.1.0-staging.bbb"), { windows: true });
        const windows = updater(release.fetch, { platform: "win32", execPath });
        expect(await windows.update()).toBe(true);
        expect(readFileSync(execPath, "utf8")).toBe("fleet-host 0.1.0-staging.bbb");
        expect(existsSync(path.join(dir, ".fleet-host.old.exe"))).toBe(true);
        windows.cleanup();
        expect(existsSync(path.join(dir, ".fleet-host.old.exe"))).toBe(false);
    });

    it("reads the zips the release script makes", () => {
        expect(unzipOne(zipOne("fleet-host.exe", Buffer.from("binary"))).toString()).toBe("binary");
    });
});
