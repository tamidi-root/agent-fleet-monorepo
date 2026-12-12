//-- A company with real agents, as the e2e sets one up in the console: the tenant owner signed in, a LiteLLM proxy and
//-- platform memory, agents hired and each given a computer (fleet-host from source, lib/fleet-host.mjs).
import { spawnSync } from "node:child_process";
import { expect, type Page } from "@playwright/test";
import { newOwner } from "./local.mjs";

export const PROXY = process.env.E2E_LITELLM_URL || "";
export const PROXY_KEY = process.env.E2E_LITELLM_KEY || "";
export const MODELS = (process.env.E2E_MODELS || "claude-sonnet-5-5,claude-haiku-5-5").split(",");

export const setUpCompany = async (page: Page, label: string, name: string) => {
    const owner = await newOwner(label);
    await page.goto("/login");
    await page.evaluate((session) => localStorage.setItem("af.console.session", JSON.stringify(session)), owner.session);
    await page.goto("/welcome");
    await page.getByRole("textbox").first().fill(name);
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
    return owner;
};

//-- the secretary (path /team/hire-secretary) or an agent of a role
export const hire = async (page: Page, path: string, name: string, personality: string, role?: string) => {
    await page.goto(path);
    await page.locator("input:visible").first().fill(name);
    await page.getByText(personality, { exact: true }).click();
    if (role) await page.getByRole("radiogroup", { name: "Role" }).getByText(role, { exact: true }).click();
    await page.getByRole("button", { name: /^Hire/ }).click();
    await page.waitForURL(/\/team\/[0-9a-f]{24}$/);
    return page.url().split("/").pop() as string;
};

//-- a computer for each agent, online, and the agent assigned to it (`machines`: computers(image) of lib/fleet-host.mjs)
export const giveComputers = async (page: Page, machines: { start: (name: string, command: string) => unknown }, team: [string, string][]) => {
    for (const [agentId, name] of team) {
        await page.goto("/computers");
        await page.getByRole("button", { name: "Add computer" }).click();
        await page.locator("input:visible").first().fill(name);
        await page.getByRole("button", { name: /Continue/ }).click();
        const command = page.getByText(/fleet-host register --token/).first();
        await expect(command).toBeVisible();
        machines.start(name, (await command.innerText()).trim());
        await expect(async () => {
            await page.goto("/computers");
            await expect(page.getByRole("row", { name: new RegExp(name) }).getByText(/^online$/i)).toBeVisible({ timeout: 5_000 });
        }).toPass({ timeout: 180_000, intervals: [5_000] });
        await page.goto(`/team/${agentId}`);
        await page.getByRole("button", { name: "Assign computer" }).click();
        await page.getByText(name, { exact: true }).last().click();
        await page.getByRole("button", { name: "Save" }).click();
        await expect(page.getByText(/^(equipping|available|working)$/i).first()).toBeVisible();
    }
};

//-- Python run in an agent's own container, against its own memory (/fleet): its last line, as JSON
export const inAgent = (agentId: string, python: string) => {
    const run = spawnSync("docker", ["exec", `fleet-agent-${agentId}`, "python", "-c", python], { encoding: "utf8" });
    if (run.status !== 0) throw new Error(`in the agent: ${run.stderr.slice(-600)}`);
    return JSON.parse(run.stdout.trim().split("\n").pop()!);
};

//-- who an agent's own runtime says a Telegram account is, read from its memory as a message from it would be
export const whoIs = (agentId: string, account: string) =>
    inAgent(
        agentId,
        "import json; from agent_runtime import identity; from agent_runtime.memory import Memory; " +
            `s = identity.resolve(Memory('/fleet/memory.db'), 'telegram', '${account}'); ` +
            "print(json.dumps({'trust': s.trust, 'owner': s.owner, 'email': s.email, 'projects': list(s.projects)}))",
    ) as { trust: string; owner: boolean; email: string; projects: string[] };

//-- the tenant owner's message to an agent in the console, once its chat is open (its key made)
export const tell = async (page: Page, agentId: string, name: string, text: string) => {
    const box = page.getByPlaceholder(`Message ${name}…`);
    await expect(async () => {
        await page.goto(`/team/${agentId}`);
        await page.getByRole("button", { name: "Message" }).click();
        await expect(box).toBeEnabled({ timeout: 10_000 });
    }).toPass({ timeout: 180_000, intervals: [5_000] });
    await box.fill(text);
    const sent = page.waitForResponse((response) => /\/agent\/\w+\/chat$/.test(new URL(response.url()).pathname) && response.request().method() === "POST");
    await box.press("Enter");
    expect((await sent).ok()).toBeTruthy();
};
