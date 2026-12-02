#!/usr/bin/env node
//-- Builds fleet-host (docs/computer-registration.md §6a).
//--
//--   node scripts/build.mjs                                   bundle only: dist/fleet-host.cjs
//--   node scripts/build.mjs --targets linux-x64,windows-x64   + single binaries in dist/release/
//--   node scripts/build.mjs --targets all --version 0.2.0
//--
//-- Binaries are Node single executable applications: the bundle injected into the official Node binary of the
//-- same version, downloaded from nodejs.org and checked against its SHASUMS256.txt. darwin targets are signed
//-- ad hoc and must be built on macOS (codesign); the others build anywhere.
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { chmodSync, copyFileSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { build } from "esbuild";

const APP = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const DIST = path.join(APP, "dist");
const RELEASE = path.join(DIST, "release");
const CACHE = path.join(DIST, ".node-cache");
const SEA_FUSE = "NODE_SEA_FUSE_fce680ab2cc467b6e072b8b5df1996b2";

export const TARGETS = ["linux-x64", "linux-arm64", "darwin-x64", "darwin-arm64", "windows-x64", "windows-arm64"];

const args = process.argv.slice(2);
const flag = (name) => {
    const index = args.indexOf(`--${name}`);
    return index >= 0 ? args[index + 1] : undefined;
};

const version = flag("version") || JSON.parse(readFileSync(path.join(APP, "package.json"), "utf8")).version;
const targetsFlag = flag("targets");
const targets = targetsFlag === "all" ? TARGETS : (targetsFlag?.split(",").filter(Boolean) ?? []);

for (const target of targets) {
    if (!TARGETS.includes(target)) {
        throw new Error(`Unknown target ${target}; one of ${TARGETS.join(", ")}`);
    }
}

const run = (command, commandArgs, options = {}) => execFileSync(command, commandArgs, { stdio: "inherit", ...options });

//-- 1. bundle: one CommonJS file, `common/host-protocol` inlined, the version and the release public key baked in (self-update)
mkdirSync(DIST, { recursive: true });
const bundle = path.join(DIST, "fleet-host.cjs");
await build({
    entryPoints: [path.join(APP, "src/index.ts")],
    outfile: bundle,
    bundle: true,
    platform: "node",
    format: "cjs",
    target: "node22",
    minify: false,
    legalComments: "none",
    define: { __FLEET_HOST_VERSION__: JSON.stringify(version), __FLEET_HOST_RELEASE_KEY__: JSON.stringify(readFileSync(path.join(APP, "release-key.pub.pem"), "utf8").trim()) },
    logLevel: "warning",
});
console.log(`bundle: ${path.relative(APP, bundle)} (${version})`);

if (!targets.length) {
    process.exit(0);
}

//-- 2. the SEA blob (portable: no snapshot, no code cache)
const blob = path.join(DIST, "sea-prep.blob");
const seaConfig = path.join(DIST, "sea-config.json");
writeFileSync(seaConfig, JSON.stringify({ main: bundle, output: blob, disableExperimentalSEAWarning: true, useSnapshot: false, useCodeCache: false }));
run(process.execPath, ["--experimental-sea-config", seaConfig]);

//-- 3. one binary per target
const nodeVersion = process.version;
const NODE_DIST = `https://nodejs.org/dist/${nodeVersion}`;

const download = async (url, file) => {
    if (existsSync(file)) return file;
    const response = await fetch(url);
    if (!response.ok) throw new Error(`${url}: HTTP ${response.status}`);
    mkdirSync(path.dirname(file), { recursive: true });
    writeFileSync(file, Buffer.from(await response.arrayBuffer()));
    return file;
};

let shasums;
const verifyNodeDownload = async (file, remoteName) => {
    shasums ??= await (await fetch(`${NODE_DIST}/SHASUMS256.txt`)).text();
    const expected = shasums.split("\n").find((line) => line.trim().endsWith(`  ${remoteName}`))?.split(/\s+/)[0];
    const actual = createHash("sha256").update(readFileSync(file)).digest("hex");
    if (!expected || expected !== actual) {
        rmSync(file, { force: true });
        throw new Error(`Checksum mismatch for ${remoteName}`);
    }
};

//-- the official node binary for a target
const nodeBinary = async (target) => {
    const [os, arch] = target.split("-");
    const dir = path.join(CACHE, `${nodeVersion}-${target}`);

    if (os === "windows") {
        const remote = `win-${arch}/node.exe`;
        const file = await download(`${NODE_DIST}/${remote}`, path.join(dir, "node.exe"));
        await verifyNodeDownload(file, remote);
        return file;
    }

    const name = `node-${nodeVersion}-${os}-${arch}`;
    const archiveName = `${name}.tar.gz`;
    const archive = await download(`${NODE_DIST}/${archiveName}`, path.join(dir, archiveName));
    await verifyNodeDownload(archive, archiveName);
    const binary = path.join(dir, "node");
    if (!existsSync(binary)) {
        run("tar", ["-xzf", archive, "-C", dir, "--strip-components=2", `${name}/bin/node`]);
    }
    return binary;
};

mkdirSync(RELEASE, { recursive: true });
const postject = path.join(APP, "node_modules/.bin/postject");
const postjectBin = existsSync(postject) ? postject : path.join(APP, "../../node_modules/.bin/postject");

for (const target of targets) {
    const darwin = target.startsWith("darwin");
    if (darwin && process.platform !== "darwin") {
        throw new Error(`${target} must be built on macOS (the binary is signed with codesign)`);
    }

    const out = path.join(RELEASE, `fleet-host-${target}${target.startsWith("windows") ? ".exe" : ""}`);
    copyFileSync(await nodeBinary(target), out);
    chmodSync(out, 0o755);

    if (darwin) {
        run("codesign", ["--remove-signature", out]);
    }
    run(postjectBin, [out, "NODE_SEA_BLOB", blob, "--sentinel-fuse", SEA_FUSE, ...(darwin ? ["--macho-segment-name", "NODE_SEA"] : [])]);
    if (darwin) {
        run("codesign", ["--sign", "-", out]);
    }
    console.log(`binary: ${path.relative(APP, out)}`);
}
