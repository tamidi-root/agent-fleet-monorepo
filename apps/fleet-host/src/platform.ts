import { execFileSync } from "node:child_process";
import { accessSync, constants } from "node:fs";
import path from "node:path";

//-- Where fleet-host keeps things, per OS. FLEET_HOST_ROOT overrides the state root (tests, development).
export type Os = "linux" | "darwin" | "win32";

export const currentOs = (): Os => {
    if (process.platform === "linux" || process.platform === "darwin" || process.platform === "win32") {
        return process.platform;
    }
    throw new Error(`fleet-host does not support ${process.platform} yet (Linux, macOS and Windows only)`);
};

export const stateRoot = (os: Os = currentOs()) => {
    if (process.env.FLEET_HOST_ROOT) {
        return process.env.FLEET_HOST_ROOT;
    }
    switch (os) {
        case "linux":
            return "/var/lib/fleet-host";
        case "darwin":
            return "/Library/Application Support/fleet-host";
        case "win32":
            return path.win32.join(process.env.ProgramData || "C:\\ProgramData", "fleet-host");
    }
};

//-- How a service starts this program: the single binary itself, or node + this script when run from source.
export const selfCommand = (): string[] => {
    const script = process.argv[1];
    const runningScript = !!script && /\.(c|m)?(j|t)s$/.test(script);
    return runningScript ? [process.execPath, ...process.execArgv, path.resolve(script)] : [process.execPath];
};

//-- root on Linux / macOS, an elevated prompt on Windows
export const isAdmin = (os: Os = currentOs()) => {
    if (os === "win32") {
        try {
            execFileSync("net", ["session"], { stdio: "ignore", windowsHide: true });
            return true;
        } catch {
            return false;
        }
    }
    return process.getuid?.() === 0;
};

export const requireAdmin = (os: Os = currentOs()) => {
    if (!isAdmin(os)) {
        throw new Error(os === "win32" ? "Run this in PowerShell as Administrator." : "Run this with sudo.");
    }
};

//-- an executable on PATH, like `which`
export const which = (name: string, os: Os = currentOs()) => {
    const dirs = (process.env.PATH || "").split(os === "win32" ? ";" : ":").filter(Boolean);
    const names = os === "win32" ? [`${name}.exe`, `${name}.cmd`, name] : [name];
    for (const dir of dirs) {
        for (const candidate of names) {
            const full = path.join(dir, candidate);
            try {
                accessSync(full, os === "win32" ? constants.F_OK : constants.X_OK);
                return full;
            } catch {
                //-- not here
            }
        }
    }
    return undefined;
};
