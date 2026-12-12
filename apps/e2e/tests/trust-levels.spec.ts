//-- Trust levels (design/trust-levels-plan.md): the tenant owner tells Lisa, the secretary, that a Telegram account is
//-- Tuyên, the PO, trusted on prochain; Lisa tells Nathan, the PM of prochain and of textkit. Nathan's runtime then gives
//-- that account, on prochain, the terminal and prochain's secrets (MONGO_NATHAN_URI): a turn for her there is one with
//-- tools; on textkit, look-ups only, and nothing for her before Lisa's word. Read in Nathan's own container, as his
//-- runtime decides it for a message from her (no real Telegram here).
//--
//-- Needs: the local backend (apps/backend, its .env) and console running, Docker, a runtime image built from this tree
//-- (FLEET_RUNTIME_IMAGE, default fleet-runtime:e2e), and a LiteLLM proxy (E2E_LITELLM_URL, E2E_LITELLM_KEY).
//-- E2E_LOGS: a folder the agents' logs are kept in (lisa.log, nathan.log), passed or not.
import { writeFileSync } from "node:fs";
import { expect, test, type Page } from "@playwright/test";
import { agentLog, computers, removeAgent } from "../lib/fleet-host.mjs";
import { PROXY, PROXY_KEY, giveComputers, hire, inAgent, setUpCompany, tell, whoIs } from "../lib/team";

const IMAGE = process.env.FLEET_RUNTIME_IMAGE || "fleet-runtime:e2e";
const PO = "777000777";
const AGENT_WORK_MS = 10 * 60 * 1000;
//-- a read-only URI that goes nowhere: only that it reaches her terminal by name is checked
const URI = "mongodb://reader:e2e-Readonly-pw@127.0.0.1:1/prochain";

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

const project = async (page: Page, name: string, goal: string) => {
    await page.goto("/projects/new");
    await page.getByPlaceholder("marketing-site").fill(name);
    await page.getByPlaceholder("What should this project achieve? The team reads this first.").fill(goal);
    await page.getByRole("radio", { name: /Nathan/ }).click();
    await page.getByRole("button", { name: "Create project" }).click();
    await page.waitForURL(/\/projects\/[0-9a-f]{24}$/);
    return page.url().split("/").pop() as string;
};

//-- what Nathan's runtime gives a Telegram message from this account on a project: the turn's scope, and the project
//-- secrets its terminal would have by name
const turnFor = (nathan: string, account: string, projectId: string, projects: string[]) =>
    inAgent(
        nathan,
        "import json; from agent_runtime import identity; from agent_runtime.memory import Memory; from agent_runtime.turn import Scope; " +
            "from agent_runtime.project_secrets import ProjectSecrets; " +
            `s = identity.resolve(Memory('/fleet/memory.db'), 'telegram', '${account}'); ` +
            `scope = Scope.of(s, '${projectId}', ${JSON.stringify(projects)}); ` +
            `names = [x.get('name') for x in ProjectSecrets('/fleet', print).for_project('${projectId}')] if scope.tools == 'all' else []; ` +
            "print(json.dumps({'trust': s.trust, 'tools': scope.tools, 'owner': scope.owner, 'project': scope.project, 'secrets': names}))",
    ) as { trust: string; tools: string; owner: boolean; project: string | null; secrets: string[] };

test("someone the secretary trusts on a project has the PM's terminal there, and only there", async ({ page }) => {
    await test.step("a company with a LiteLLM proxy and platform memory", () => setUpCompany(page, "levels", "E2E Levels"));

    const team = await test.step("Lisa the secretary and Nathan, a PM, each on a computer", async () => {
        const lisa = await hire(page, "/team/hire-secretary", "Lisa", "organized");
        const nathan = await hire(page, "/team/hire", "Nathan", "careful", "Project manager");
        agents.push([lisa, "lisa"], [nathan, "nathan"]);
        return { lisa, nathan };
    });

    const projects = await test.step("Nathan runs prochain and textkit; prochain has MONGO_NATHAN_URI for its PM", async () => {
        const prochain = await project(page, "prochain", "Prochain: the ERP.");
        const textkit = await project(page, "textkit", "textkit: text helpers.");
        await page.goto(`/projects/${prochain}`);
        await page.getByRole("tab", { name: "Secrets" }).click();
        await page.getByRole("tabpanel").getByRole("button", { name: "+ Add secret" }).click();
        const dialog = page.getByRole("dialog");
        await dialog.getByLabel("Name").fill("MONGO_NATHAN_URI");
        await dialog.getByLabel("Value").fill(URI);
        await dialog.getByLabel("Engineer").uncheck();
        await dialog.getByRole("button", { name: "Add secret" }).click();
        await expect(dialog).toBeHidden();
        return { prochain, textkit };
    });

    await test.step("their computers", () => giveComputers(page, machines, [[team.lisa, "e2e-lisa"], [team.nathan, "e2e-nathan"]]));
    const mine = [projects.prochain, projects.textkit];

    await test.step("before: Tuyen's Telegram account is unknown to Nathan, and the secret reaches him", async () => {
        //-- the console page stays open: its key sync gives Nathan the secret once his key is made
        await expect(async () => {
            await page.goto(`/projects/${projects.prochain}`);
            const nobody = turnFor(team.nathan, PO, projects.prochain, mine);
            expect(nobody.trust).toBe("unverified");
            expect(nobody.tools).toBe("read_only");
            const names = inAgent(team.nathan,
                `import json; from agent_runtime.project_secrets import ProjectSecrets; print(json.dumps([x.get('name') for x in ProjectSecrets('/fleet', print).for_project('${projects.prochain}')]))`);
            expect(names).toContain("MONGO_NATHAN_URI");
        }).toPass({ timeout: 300_000, intervals: [10_000] });
    });

    await test.step("the tenant owner tells Lisa who Tuyen is, and asks her to tell Nathan", async () => {
        await tell(page, team.lisa, "Lisa",
            `Lisa, the Telegram account ${PO} is Tuyen (tuyen@prochain.test), the PO of prochain. She is trusted on prochain: ` +
            "Nathan should run things for her there, like counting documents in the DB. Please tell Nathan.");
    });

    await test.step("after: on prochain her turn has the terminal and MONGO_NATHAN_URI; on textkit, look-ups only", async () => {
        await expect(async () => {
            const there = turnFor(team.nathan, PO, projects.prochain, mine);
            expect(there, JSON.stringify(there)).toMatchObject({ trust: "trusted", tools: "all", owner: false, project: projects.prochain });
            expect(there.secrets).toContain("MONGO_NATHAN_URI");
        }).toPass({ timeout: AGENT_WORK_MS, intervals: [15_000] });
        const elsewhere = turnFor(team.nathan, PO, projects.textkit, mine);
        expect(elsewhere).toMatchObject({ trust: "trusted", tools: "read_only", owner: false });
        const sender = whoIs(team.nathan, PO);
        expect(sender.projects).toEqual([projects.prochain]);
        expect(sender.owner).toBe(false);
        expect(agentLog(team.nathan)).toMatch(new RegExp(`The secretary Lisa said: telegram:${PO} = .* \\(trusted on ${projects.prochain}\\)`));
    });
});
