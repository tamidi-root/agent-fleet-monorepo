#!/usr/bin/env node
import { parseArgs } from "./cli.js";
import { cleanup, register, run, status, unregister } from "./commands.js";
import { VERSION } from "./version.js";

const HELP = `fleet-host ${VERSION}: turn this machine into computers for your agents

  fleet-host register --token <token> --tenant-key <fingerprint> --secret <hex> [--api <url>]
                                                      register a computer (Settings → Computers → Add computer)
  fleet-host status                                   computers on this machine
  fleet-host unregister <name>                        remove a computer from your company and clean it up
  fleet-host cleanup <name>                           remove what is left of a computer on this machine
  fleet-host --version

Linux and macOS: run with sudo. Windows: run in PowerShell as Administrator.
`;

async function main() {
    const command = parseArgs(process.argv.slice(2));

    switch (command.name) {
        case "register":
            return await register(command.token, command.api, command.tenantKey, command.secret);
        case "run":
            return await run(command.computer);
        case "status":
            return await status();
        case "unregister":
            return await unregister(command.computer);
        case "cleanup":
            return cleanup(command.computer);
        case "version":
            return console.log(VERSION);
        default:
            console.log(HELP);
    }
}

main().catch((error) => {
    console.error(error instanceof Error ? error.message : error);
    process.exit(1);
});
