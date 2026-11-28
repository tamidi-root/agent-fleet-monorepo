#!/usr/bin/env node
import { parseArgs } from "./cli.js";

const HELP = `fleet-host: turn this machine into computers for your agents

  fleet-host register --token <token> [--api <url>]   register this machine with your company
  fleet-host run [--api <url>]                        keep agent laptops running (pull-based, works behind NAT)
`;

async function main() {
    const command = parseArgs(process.argv.slice(2));

    switch (command.name) {
        case "register":
            //-- TODO: exchange the registration token for a host credential, report CPU/RAM/disk
            console.log(`register: not implemented yet (api ${command.api})`);
            break;
        case "run":
            //-- TODO: open wss to the control plane, heartbeat, apply laptop commands via DockerLaptopManager
            console.log(`run: not implemented yet (api ${command.api})`);
            break;
        default:
            console.log(HELP);
    }
}

main().catch((error) => {
    console.error(error instanceof Error ? error.message : error);
    process.exit(1);
});
