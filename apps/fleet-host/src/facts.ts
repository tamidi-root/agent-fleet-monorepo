import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, statfsSync } from "node:fs";
import os from "node:os";
import path from "node:path";

import { currentOs, type Os, stateRoot, which } from "./platform.js";

//-- What a computer reports at registration: the whole machine, and whether it could run a laptop later.
//-- Registration sets nothing up; these are checks only.
export interface Facts {
    kind: "DOCKER";
    os?: string;
    arch?: string;
    cores?: number;
    memoryGb?: number;
    diskTotalGb?: number;
    containerRuntime?: string;
    rootless?: boolean;
    browser?: boolean;
    dockerInSandbox?: boolean;
}

const GIB = 1024 ** 3;

const readText = (file: string) => {
    try {
        return readFileSync(file, "utf8");
    } catch {
        return undefined;
    }
};

const run = (command: string, args: string[]) => {
    try {
        return execFileSync(command, args, { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"], windowsHide: true }).trim();
    } catch {
        return undefined;
    }
};

export const osName = (current: Os = currentOs()) => {
    switch (current) {
        case "linux": {
            const pretty = readText("/etc/os-release")?.match(/^PRETTY_NAME="?([^"\n]+)"?/m)?.[1];
            return pretty || `Linux ${os.release()}`;
        }
        case "darwin": {
            const version = run("sw_vers", ["-productVersion"]);
            return version ? `macOS ${version}` : `macOS ${os.release()}`;
        }
        case "win32":
            return os.version() || `Windows ${os.release()}`;
    }
};

//-- the cgroup memory limit when it is lower than the machine (a container or a VM slice)
const memoryBytes = (current: Os) => {
    const total = os.totalmem();
    if (current !== "linux") {
        return total;
    }
    const limit = Number(readText("/sys/fs/cgroup/memory.max")?.trim());
    return Number.isFinite(limit) && limit > 0 && limit < total ? limit : total;
};

//-- the file system the state lives on (the first existing parent)
export const diskOf = (current: Os = currentOs()) => {
    let dir = stateRoot(current);
    while (!existsSync(dir) && path.dirname(dir) !== dir) {
        dir = path.dirname(dir);
    }
    try {
        const stats = statfsSync(dir);
        return { totalGb: Math.round((stats.blocks * stats.bsize) / GIB), usedGb: Math.round(((stats.blocks - stats.bfree) * stats.bsize) / GIB) };
    } catch {
        return undefined;
    }
};

export const detectFacts = (current: Os = currentOs()): Facts => {
    const containerRuntime = which("docker", current) ? "docker" : which("podman", current) ? "podman" : undefined;
    const linux = current === "linux";

    return {
        kind: "DOCKER",
        os: osName(current),
        arch: process.arch,
        cores: typeof os.availableParallelism === "function" ? os.availableParallelism() : os.cpus().length,
        memoryGb: Math.round(memoryBytes(current) / GIB),
        diskTotalGb: diskOf(current)?.totalGb,
        containerRuntime,
        //-- rootless containers need user namespaces (newuidmap + subuid ranges) and cgroup v2; on macOS and
        //-- Windows containers run inside a VM instead
        rootless: linux ? !!which("newuidmap", current) && existsSync("/etc/subuid") && existsSync("/sys/fs/cgroup/cgroup.controllers") : false,
        //-- the laptop image brings its own browser; it needs a 64-bit machine
        browser: process.arch === "x64" || process.arch === "arm64",
        //-- Docker inside a laptop needs a sandboxing runtime (sysbox or gVisor)
        dockerInSandbox: linux ? !!which("sysbox-runc", current) || !!which("runsc", current) : false,
    };
};

//-- live usage of the machine for heartbeats
export class MetricsSampler {
    private last = this.cpuTimes();

    constructor(private readonly current: Os = currentOs()) {}

    private cpuTimes() {
        return os.cpus().reduce(
            (sum, cpu) => {
                const total = Object.values(cpu.times).reduce((a, b) => a + b, 0);
                return { idle: sum.idle + cpu.times.idle, total: sum.total + total };
            },
            { idle: 0, total: 0 },
        );
    }

    private ramPct() {
        if (this.current === "linux") {
            const info = readText("/proc/meminfo");
            const total = Number(info?.match(/^MemTotal:\s+(\d+)/m)?.[1]);
            const available = Number(info?.match(/^MemAvailable:\s+(\d+)/m)?.[1]);
            if (total > 0 && available >= 0) {
                return ((total - available) / total) * 100;
            }
        }
        return (1 - os.freemem() / os.totalmem()) * 100;
    }

    sample() {
        const now = this.cpuTimes();
        const total = now.total - this.last.total;
        const idle = now.idle - this.last.idle;
        this.last = now;
        return {
            cpuPct: total > 0 ? Math.round(((total - idle) / total) * 1000) / 10 : undefined,
            ramPct: Math.round(this.ramPct() * 10) / 10,
            diskUsedGb: diskOf(this.current)?.usedGb,
        };
    }
}
