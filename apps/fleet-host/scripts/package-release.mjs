#!/usr/bin/env node
//-- Packages a fleet-host release for get.<domain> (docs/computer-registration.md §6a).
//--
//--   FLEET_HOST_SIGNING_KEY="$(cat release-key.pem)" \
//--     node scripts/package-release.mjs --version 0.2.0 --base-url https://get.agents.tamidi.com
//--
//-- Reads the binaries in dist/release/ (scripts/build.mjs) and writes dist/publish/, the tree to upload under
//-- www/get:
//--   install.sh, install.ps1                    base URL and release public key filled in
//--   fleet-host/latest-<os>                     the version, one per OS with binaries in this release (a release may lack
//--                                              an OS whose build failed: that OS stays on its last release)
//--   fleet-host/latest                          the version, for binaries that predate latest-<os>
//--   fleet-host/<version>/fleet-host-<os>-<arch>.gz   (linux, darwin; .zip for windows)
//--   fleet-host/<version>/SHA256SUMS            checksums of the archives
//--   fleet-host/<version>/SHA256SUMS.sig        ECDSA P-256 / SHA-256, DER  (install.sh: openssl)
//--   fleet-host/<version>/SHA256SUMS.p1363      the same signature as raw r||s (install.ps1: .NET)
import { createHash, createPrivateKey, createPublicKey, sign } from "node:crypto";
import { mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { crc32, deflateRawSync, gzipSync } from "node:zlib";

const APP = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const RELEASE = path.join(APP, "dist/release");
const PUBLISH = path.join(APP, "dist/publish");

const args = process.argv.slice(2);
const flag = (name) => {
    const index = args.indexOf(`--${name}`);
    return index >= 0 ? args[index + 1] : undefined;
};

const version = flag("version");
const baseUrl = flag("base-url")?.replace(/\/+$/, "");
const keyPem = process.env.FLEET_HOST_SIGNING_KEY;

if (!version || !/^\d+\.\d+\.\d+([-.][0-9A-Za-z.-]+)?$/.test(version)) throw new Error("--version x.y.z is required");
if (!baseUrl || !/^https?:\/\/[^\s/]+$/.test(baseUrl)) throw new Error("--base-url https://get.<domain> is required");
if (!keyPem) throw new Error("FLEET_HOST_SIGNING_KEY (the release key, PEM) is required; see scripts/release-key.mjs");

const privateKey = createPrivateKey(keyPem);
if (privateKey.asymmetricKeyType !== "ec" || privateKey.asymmetricKeyDetails?.namedCurve !== "prime256v1") {
    throw new Error("FLEET_HOST_SIGNING_KEY must be an ECDSA P-256 key");
}
const publicKey = createPublicKey(privateKey);
//-- the binaries only take releases signed for the key they were built with (release-key.pub.pem)
const builtFor = createPublicKey(readFileSync(path.join(APP, "release-key.pub.pem"), "utf8"));
if (!publicKey.equals(builtFor)) throw new Error("FLEET_HOST_SIGNING_KEY doesn't match release-key.pub.pem: the binaries couldn't update to this release");

//-- a zip with one deflated file (Windows unpacks it with Expand-Archive)
const zipOne = (name, data) => {
    const nameBytes = Buffer.from(name);
    const compressed = deflateRawSync(data, { level: 9 });
    const crc = crc32(data);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4); //-- version needed
    local.writeUInt16LE(0, 6); //-- flags
    local.writeUInt16LE(8, 8); //-- deflate
    local.writeUInt32LE(0, 10); //-- time / date
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(compressed.length, 18);
    local.writeUInt32LE(data.length, 22);
    local.writeUInt16LE(nameBytes.length, 26);
    local.writeUInt16LE(0, 28);

    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(20, 4); //-- made by
    central.writeUInt16LE(20, 6);
    central.writeUInt16LE(0, 8);
    central.writeUInt16LE(8, 10);
    central.writeUInt32LE(0, 12);
    central.writeUInt32LE(crc, 16);
    central.writeUInt32LE(compressed.length, 20);
    central.writeUInt32LE(data.length, 24);
    central.writeUInt16LE(nameBytes.length, 28);
    central.writeUInt32LE(0, 30); //-- extra, comment
    central.writeUInt32LE(0, 34); //-- disk, internal attributes
    central.writeUInt32LE(0, 38); //-- external attributes
    central.writeUInt32LE(0, 42); //-- offset of the local header

    const centralOffset = local.length + nameBytes.length + compressed.length;
    const end = Buffer.alloc(22);
    end.writeUInt32LE(0x06054b50, 0);
    end.writeUInt16LE(1, 8);
    end.writeUInt16LE(1, 10);
    end.writeUInt32LE(central.length + nameBytes.length, 12);
    end.writeUInt32LE(centralOffset, 16);

    return Buffer.concat([local, nameBytes, compressed, central, nameBytes, end]);
};

rmSync(PUBLISH, { recursive: true, force: true });
const versionDir = path.join(PUBLISH, "fleet-host", version);
mkdirSync(versionDir, { recursive: true });

const binaries = readdirSync(RELEASE).filter((file) => /^fleet-host-(linux|darwin|windows)-(x64|arm64)(\.exe)?$/.test(file) && statSync(path.join(RELEASE, file)).isFile());
if (!binaries.length) throw new Error(`No binaries in ${RELEASE}; run scripts/build.mjs --targets … first`);

const sums = [];
for (const binary of binaries.sort()) {
    const data = readFileSync(path.join(RELEASE, binary));
    const windows = binary.endsWith(".exe");
    const archive = windows ? binary.replace(/\.exe$/, ".zip") : `${binary}.gz`;
    const packed = windows ? zipOne("fleet-host.exe", data) : gzipSync(data, { level: 9 });
    writeFileSync(path.join(versionDir, archive), packed);
    sums.push(`${createHash("sha256").update(packed).digest("hex")}  ${archive}`);
    console.log(`${archive}  ${(packed.length / 1024 / 1024).toFixed(1)} MB`);
}

const sumsText = Buffer.from(`${sums.join("\n")}\n`);
writeFileSync(path.join(versionDir, "SHA256SUMS"), sumsText);
writeFileSync(path.join(versionDir, "SHA256SUMS.sig"), sign("sha256", sumsText, privateKey));
writeFileSync(path.join(versionDir, "SHA256SUMS.p1363"), sign("sha256", sumsText, { key: privateKey, dsaEncoding: "ieee-p1363" }));

//-- the installers, with this environment's URL and the release public key
const publicPem = publicKey.export({ type: "spki", format: "pem" }).toString().trim();
const jwk = publicKey.export({ format: "jwk" });
const base64 = (base64url) => Buffer.from(base64url, "base64url").toString("base64");

const render = (file, values) => {
    let text = readFileSync(path.join(APP, "install", file), "utf8");
    for (const [placeholder, value] of Object.entries(values)) {
        text = text.split(placeholder).join(value);
    }
    if (/__FLEET_HOST_[A-Z_]+__/.test(text)) throw new Error(`${file}: a placeholder was left unfilled`);
    writeFileSync(path.join(PUBLISH, file), text);
};
render("install.sh", { __FLEET_HOST_BASE_URL__: baseUrl, __FLEET_HOST_PUBLIC_KEY_PEM__: publicPem });
render("install.ps1", { __FLEET_HOST_BASE_URL__: baseUrl, __FLEET_HOST_PUBLIC_KEY_X__: base64(jwk.x), __FLEET_HOST_PUBLIC_KEY_Y__: base64(jwk.y) });

const systems = [...new Set(binaries.map((binary) => binary.split("-")[2]))].sort();
for (const os of systems) writeFileSync(path.join(PUBLISH, "fleet-host", `latest-${os}`), `${version}\n`);
writeFileSync(path.join(PUBLISH, "fleet-host", "latest"), `${version}\n`);
const missing = ["darwin", "linux", "windows"].filter((os) => !systems.includes(os));
if (missing.length) console.log(`${process.env.GITHUB_ACTIONS ? "::warning::" : ""}fleet-host ${version} has no ${missing.join(", ")} binaries: ${missing.join(", ")} stays on its last release`);
console.log(`publish: ${path.relative(APP, PUBLISH)} (fleet-host ${version} for ${baseUrl}: ${systems.join(", ")})`);
