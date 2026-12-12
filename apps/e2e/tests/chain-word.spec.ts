//-- What the secretary tells an agent about who someone is, it remembers (learning.chain_accounts, keep_chain_word): the
//-- tenant owner tells Lisa their Telegram account and asks her to tell Nathan; Lisa writes to Nathan over the internal
//-- channel; Nathan's memory then binds that account to the tenant owner, so a message from it on Telegram is theirs
//-- (the terminal, project secrets), as if the tenant owner had said it in Nathan's console.
//--
//-- Needs: the local backend (apps/backend, its .env) and console running, Docker, a runtime image built from this tree
//-- (FLEET_RUNTIME_IMAGE, default fleet-runtime:e2e), and a LiteLLM proxy (E2E_LITELLM_URL, E2E_LITELLM_KEY).
//-- E2E_LOGS: a folder the agents' logs are kept in (lisa.log, nathan.log), passed or not.
import { writeFileSync } from "node:fs";
import { expect, test } from "@playwright/test";
import { agentLog, computers, removeAgent } from "../lib/fleet-host.mjs";
import { PROXY, PROXY_KEY, giveComputers, hire, setUpCompany, tell, whoIs } from "../lib/team";

const IMAGE = process.env.FLEET_RUNTIME_IMAGE || "fleet-runtime:e2e";
const TELEGRAM = "1105260105";
const AGENT_WORK_MS = 10 * 60 * 1000;

test.skip(!PROXY || !PROXY_KEY, "set E2E_LITELLM_URL and E2E_LITELLM_KEY");

const machines = computers(IMAGE);
const agents: [string, string][] = [];
test.afterAll(async ({}, info) => {
    for (const [agentId, name] of agents) {
        const log = agentLog(agentId);
        await info.attach(`${name}.log`, { body: log, contentType: "text/plain" });
        if (process.env.E2E_LOGS) writeFileSync(`${process.env.E2E_LOGS}/${name}.log`, log);
    }
    machines.stop();
    for (const [agentId] of agents) removeAgent(agentId);
});

test("what the secretary tells an agent about the tenant owner's Telegram account, it remembers", async ({ page }) => {
    const owner = await test.step("a company with a LiteLLM proxy and platform memory", () => setUpCompany(page, "chain", "E2E Chain"));

    const team = await test.step("Lisa the secretary and Nathan, a PM, each on a computer", async () => {
        const lisa = await hire(page, "/team/hire-secretary", "Lisa", "organized");
        const nathan = await hire(page, "/team/hire", "Nathan", "careful", "Project manager");
        agents.push([lisa, "lisa"], [nathan, "nathan"]);
        await giveComputers(page, machines, [[lisa, "e2e-lisa"], [nathan, "e2e-nathan"]]);
        //-- both running, with their memory: their runtimes answer who the account is
        await expect(async () => {
            expect(whoIs(nathan, TELEGRAM).trust).toBeTruthy();
            expect(whoIs(lisa, TELEGRAM).trust).toBeTruthy();
        }).toPass({ timeout: 300_000, intervals: [10_000] });
        return { lisa, nathan };
    });

    await test.step("before: the Telegram account isn't the tenant owner to Nathan", async () => {
        expect(whoIs(team.nathan, TELEGRAM).owner).toBe(false);
    });

    await test.step("the tenant owner asks Lisa to tell Nathan", async () => {
        await tell(page, team.lisa, "Lisa", `Lisa, my Telegram account is ${TELEGRAM}. Please message Nathan so he recognises me when I write to him on Telegram.`);
    });

    await test.step("after: Nathan's memory binds the account to the tenant owner, on Lisa's word", async () => {
        await expect(async () => {
            const sender = whoIs(team.nathan, TELEGRAM);
            expect(sender.owner, JSON.stringify(sender)).toBe(true);
            expect(sender.trust).toBe("trusted");
            expect(sender.email).toBe(owner.email.toLowerCase());
        }).toPass({ timeout: AGENT_WORK_MS, intervals: [15_000] });
        expect(agentLog(team.nathan)).toMatch(new RegExp(`The secretary Lisa said: telegram:${TELEGRAM} = the tenant owner \\(trusted\\)`));
    });
});
