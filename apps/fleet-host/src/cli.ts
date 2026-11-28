export type Command =
    | { name: "register"; token: string; api: string }
    | { name: "run"; api: string }
    | { name: "help" };

const DEFAULT_API = "https://api.agents.tamidi.com";

//-- fleet-host register --token <token> [--api <url>]
//-- fleet-host run [--api <url>]
export function parseArgs(argv: string[]): Command {
    const [name, ...rest] = argv;
    const flags = new Map<string, string>();
    for (let i = 0; i < rest.length; i += 2) {
        if (rest[i]?.startsWith("--") && rest[i + 1] !== undefined) flags.set(rest[i].slice(2), rest[i + 1]);
    }
    const api = flags.get("api") ?? DEFAULT_API;

    switch (name) {
        case "register": {
            const token = flags.get("token");
            if (!token) throw new Error("register needs --token");
            return { name, token, api };
        }
        case "run":
            return { name, api };
        default:
            return { name: "help" };
    }
}
