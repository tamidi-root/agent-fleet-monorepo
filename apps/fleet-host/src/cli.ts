import { COMPUTER_NAME_PATTERN } from "common/host-protocol";

export type Command =
    | { name: "register"; token: string; api: string; tenantKey: string; secret: string }
    | { name: "run"; computer: string }
    | { name: "status" }
    | { name: "unregister"; computer: string }
    | { name: "cleanup"; computer: string }
    | { name: "version" }
    | { name: "help" };

export const DEFAULT_API = "https://api.agents.tamidi.com";

//-- the computer name is also a directory and a service name: nothing else gets through
const computerName = (value: string | undefined, command: string) => {
    if (!value || !COMPUTER_NAME_PATTERN.test(value)) {
        throw new Error(`${command} needs a computer name, e.g. fleet-host ${command} home-server-1`);
    }
    return value;
};

//-- fleet-host register --token <token> --tenant-key <fingerprint> --secret <hex> [--api <url>]
//-- fleet-host run <name> | status | unregister <name> | cleanup <name> | --version
export function parseArgs(argv: string[]): Command {
    const [name, ...rest] = argv;
    const flags = new Map<string, string>();
    const positional: string[] = [];
    for (let i = 0; i < rest.length; i++) {
        if (rest[i].startsWith("--") && rest[i + 1] !== undefined && !rest[i + 1].startsWith("--")) {
            flags.set(rest[i].slice(2), rest[i + 1]);
            i++;
        } else {
            positional.push(rest[i]);
        }
    }

    switch (name) {
        case "register": {
            const token = flags.get("token");
            if (!token) throw new Error("register needs --token (Settings → Computers → Add computer)");
            //-- the company key's fingerprint, added by the owner's browser: the only company key this computer trusts
            const tenantKey = flags.get("tenant-key");
            if (!tenantKey || !/^[A-Za-z0-9_-]{43}$/.test(tenantKey)) throw new Error("register needs --tenant-key (copy the whole command from Settings → Computers → Add computer)");
            //-- the one-time secret the owner's browser made: it proves the computer's key to that browser
            const secret = flags.get("secret");
            if (!secret || !/^[0-9a-f]{64}$/.test(secret)) throw new Error("register needs --secret (copy the whole command from Settings → Computers → Add computer)");
            return { name, token, api: flags.get("api") ?? DEFAULT_API, tenantKey, secret };
        }
        case "run":
        case "unregister":
        case "cleanup":
            return { name, computer: computerName(positional[0], name) };
        case "status":
            return { name };
        case "version":
        case "--version":
        case "-v":
            return { name: "version" };
        default:
            return { name: "help" };
    }
}
