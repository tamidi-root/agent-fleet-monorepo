//-- What the secretary tells an agent about who someone is, it remembers (learning.chain_accounts, keep_chain_word): the
//-- tenant owner tells Lisa their Telegram account and asks her to tell Nathan; Lisa writes to Nathan over the internal
//-- channel; Nathan's memory then binds that account to the tenant owner, so a message from it on Telegram is theirs
//-- (the terminal, project secrets), as if the tenant owner had said it in Nathan's console.
//--
//-- Needs: the local backend (apps/backend, its .env) and console running, Docker, a runtime image built from this tree
//-- (FLEET_RUNTIME_IMAGE, default fleet-runtime:e2e), and a LiteLLM proxy (E2E_LITELLM_URL, E2E_LITELLM_KEY).
import { spawnSync } from "node:child_process";
import { writeFileSync } from "node:fs";
import { expect, test, type Page } from "@playwright/test";
import { agentLog, computers, removeAgent } from "../lib/fleet-host.mjs";
import { newOwner } from "../lib/local.mjs";

const PROXY = process.env.E2E_LITELLM_URL || "";
const PROXY_KEY = process.env.E2E_LITELLM_KEY || "";
const IMAGE = process.env.FLEET_RUNTIME_IMAGE || "fleet-runtime:e2e";
const MODELS = (process.env.E2E_MODELS || "claude-sonnet-5-5,claude-haiku-5-5").split(",");
const TELEGRAM = "1105260105";
const AGENT_WORK_MS = 10 * 60 * 1000;

test.skip(!PROXY || !PROXY_KEY, "set E2E_LITELLM_URL and E2E_LITELLM_KEY");

//-- who an agent's own runtime says a Telegram account is, read from its memory as a message from it would be
const whoIs = (agentId: string, account: string) => {
    const script =
        "import json; from agent_runtime import identity; from agent_runtime.memory import Memory; " +
        `s = identity.resolve(Memory('/fleet/memory.db'), 'telegram', '${account}'); ` +
        "print(json.dumps({'trust': s.trust, 'owner': s.owner, 'email': s.email}))";
    const run = spawnSync("docker", ["exec", `fleet-agent-${agentId}`, "python", "-c", script], { encoding: "utf8" });
    if (run.status !== 0) throw new Error(`whoIs: ${run.stderr.slice(-400)}`);
    return JSON.parse(run.stdout.trim().split("\n").pop()!) as { trust: string; owner: boolean; email: string };
};

const hire = async (page: Page, path: string, name: string, personality: string, role?: string) => {
    await page.goto(path);
    await page.locator("input:visible").first().fill(name);
    await page.getByText(personality, { exact: true }).click();
    if (role) await page.getByRole("radiogroup", { name: "Role" }).getByText(role, { exact: true }).click();
    await page.getByRole("button", { name: /^Hire/ }).click();
    await page.waitForURL(/\/team\/[0-9a-f]{24}$/);
    return page.url().split("/").pop() as string;
};

const addComputer = async (page: Page, name: string) => {
    await page.goto("/computers");
    await page.getByRole("button", { name: "Add computer" }).click();
    await page.locator("input:visible").first().fill(name);
    await page.getByRole("button", { name: /Continue/ }).click();
    const command = page.getByText(/fleet-host register --token/).first();
    await expect(command).toBeVisible();
    return (await command.innerText()).trim();
};

const assign = async (page: Page, agentId: string, computer: string) => {
    await page.goto(`/team/${agentId}`);
    await page.getByRole("button", { name: "Assign computer" }).click();
    await page.getByText(computer, { exact: true }).last().click();
    await page.getByRole("button", { name: "Save" }).click();
    await expect(page.getByText(/^(equipping|available|working)$/i).first()).toBeVisible();
};

const machines = computers(IMAGE);
const agents: string[] = [];
test.afterAll(async ({}, info) => {
    for (const [index, agentId] of agents.entries()) {
        const log = agentLog(agentId);
        await info.attach(`agent-${agentId}.log`, { body: log, contentType: "text/plain" });
        //-- E2E_LOGS: kept there too (lisa.log, nathan.log), passed or not
        if (process.env.E2E_LOGS) writeFileSync(`${process.env.E2E_LOGS}/${["lisa", "nathan"][index]}.log`, log);
    }
    machines.stop();
    for (const agentId of agents) removeAgent(agentId);
});

test("what the secretary tells an agent about the tenant owner's Telegram account, it remembers", async ({ page }) => {
    const owner = await newOwner("chain");

    await test.step("a company with a LiteLLM proxy and platform memory", async () => {
        await page.goto("/login");
        await page.evaluate((session) => localStorage.setItem("af.console.session", JSON.stringify(session)), owner.session);
        await page.goto("/welcome");
        await page.getByRole("textbox").first().fill("E2E Chain");
        await page.getByRole("checkbox").check();
        await page.getByRole("button", { name: /Continue/ }).click();
        await page.getByRole("button", { name: /recovery code only/i }).click();
        const code = (await page.locator("body").innerText()).match(/([A-Z0-9]{4}-){7}[A-Z0-9]{4}/)?.[0];
        expect(code, "a recovery code is shown").toBeTruthy();
        await page.getByRole("textbox").last().fill(code!.split("-").pop()!);
        await page.getByRole("button", { name: /Finish setup/ }).click();
        await page.waitForURL(/\/company/);

        await page.goto("/company/settings");
        await page.getByRole("button", { name: /Add provider/ }).click();
        await page.getByText("LiteLLM proxy", { exact: true }).click();
        await page.getByPlaceholder("https://litellm.yourcompany.com").fill(PROXY);
        await page.getByPlaceholder("sk-…").fill(PROXY_KEY);
        const models = page.getByRole("dialog").locator("input:visible").nth(2);
        for (const model of MODELS) {
            await models.fill(model);
            await models.press("Enter");
        }
        await page.getByText("Add a provider", { exact: true }).click();
        await page.getByRole("button", { name: /^Save/ }).click();
        await expect(page.getByText(/^valid$/i)).toBeVisible();
        await page.goto("/company/settings?sec=memory");
        await page.getByRole("button", { name: "Use platform storage" }).click();
        await expect(page.getByText(/^active$/i)).toBeVisible();
    });

    const team = await test.step("Lisa the secretary and Nathan, a PM, each on a computer", async () => {
        const lisa = await hire(page, "/team/hire-secretary", "Lisa", "organized");
        const nathan = await hire(page, "/team/hire", "Nathan", "careful", "Project manager");
        agents.push(lisa, nathan);
        for (const [agentId, name] of [[lisa, "e2e-lisa"], [nathan, "e2e-nathan"]]) {
            machines.start(name, await addComputer(page, name));
            await expect(async () => {
                await page.goto("/computers");
                await expect(page.getByRole("row", { name: new RegExp(name) }).getByText(/^online$/i)).toBeVisible({ timeout: 5_000 });
            }).toPass({ timeout: 180_000, intervals: [5_000] });
            await assign(page, agentId, name);
        }
        //-- both running, with their memory: Nathan's runtime answers who the account is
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
        await page.goto(`/team/${team.lisa}`);
        await page.getByRole("button", { name: "Message" }).click();
        const box = page.getByPlaceholder("Message Lisa…");
        await expect(async () => {
            await page.goto(`/team/${team.lisa}`);
            await page.getByRole("button", { name: "Message" }).click();
            await expect(box).toBeEnabled({ timeout: 10_000 });
        }).toPass({ timeout: 180_000, intervals: [5_000] });
        await box.fill(`Lisa, my Telegram account is ${TELEGRAM}. Please message Nathan so he recognises me when I write to him on Telegram.`);
        const sent = page.waitForResponse((response) => /\/agent\/\w+\/chat$/.test(new URL(response.url()).pathname) && response.request().method() === "POST");
        await box.press("Enter");
        expect((await sent).ok()).toBeTruthy();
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
