//-- The tenant owner gives the PM a coding task and sees it through, as a person would in the console: a new company,
//-- its AI provider and memory, a PM and an engineer on a project, each on a computer of its own (fleet-host from
//-- source on a local runtime image), the order, the PM's hand-in, a change request, and acceptance.
//--
//-- Needs: the local backend (apps/backend, its .env) and console running, Docker, a runtime image built from this
//-- tree (FLEET_RUNTIME_IMAGE, default fleet-runtime:e2e), and a LiteLLM proxy (E2E_LITELLM_URL, E2E_LITELLM_KEY).
import { expect, test, type Page } from "@playwright/test";
import { agentLog, computers, removeAgent } from "../lib/fleet-host.mjs";
import { newOwner } from "../lib/local.mjs";

const PROXY = process.env.E2E_LITELLM_URL || "";
const PROXY_KEY = process.env.E2E_LITELLM_KEY || "";
const IMAGE = process.env.FLEET_RUNTIME_IMAGE || "fleet-runtime:e2e";
const MODELS = (process.env.E2E_MODELS || "claude-sonnet-5-5,claude-haiku-5-5").split(",");
const AGENT_WORK_MS = 25 * 60 * 1000;

const ORDER =
    "Hi Pam, please get textkit v0.1 built: a Python package `textkit` with slugify(text) (lowercase, ASCII, Vietnamese accents removed, " +
    "words joined by '-') and word_count(text), with pytest tests and a short README. There is no git repo yet, so Eli can make one in his " +
    "working folder. Have Eli write the code and you review it before handing it to me.";
const CHANGES =
    "Two changes: map ß to 'ss' instead of dropping it (Straße → strasse), and add a word_count test that shows punctuation isn't " +
    "counted as a word.";

//-- what an agent's log must never show
const BROKEN = [/couldn't be resumed/, /Traceback \(most recent call last\)/, /no \w+ call matching .* was made in this task/];

test.skip(!PROXY || !PROXY_KEY, "set E2E_LITELLM_URL and E2E_LITELLM_KEY");

const column = (page: Page, status: string) => page.locator("section.task-column", { has: page.locator(`#tc-${status}`) });

const board = async (page: Page) => {
    await page.goto("/activities");
    await page.getByText("Tasks", { exact: true }).first().click();
};

//-- the board, reloaded until the order is in that column (the page stays open: the key sync runs in it)
const waitForOrder = async (page: Page, status: string) => {
    await expect(async () => {
        await board(page);
        await expect(column(page, status).locator("button.task-card")).toHaveCount(1, { timeout: 10_000 });
    }).toPass({ timeout: AGENT_WORK_MS, intervals: [20_000] });
};

const hire = async (page: Page, name: string, role: string) => {
    await page.goto("/team/hire");
    await page.locator("input:visible").first().fill(name);
    await page.getByText("careful", { exact: true }).click();
    await page.getByRole("radiogroup", { name: "Role" }).getByText(role, { exact: true }).click();
    await page.getByRole("button", { name: /Hire agent/ }).click();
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

test("the tenant owner gives the PM a coding task and sees it through", async ({ page }, info) => {
    const owner = await newOwner("order");
    const machines = computers(IMAGE);
    const agents: string[] = [];
    test.info().annotations.push({ type: "owner", description: owner.email }, { type: "fleet-host", description: machines.root });

    try {
        await test.step("sign in and set up the company", async () => {
            await page.goto("/login");
            await page.evaluate((session) => localStorage.setItem("af.console.session", JSON.stringify(session)), owner.session);
            await page.goto("/welcome");
            await page.getByRole("textbox").first().fill("E2E Works");
            await page.getByRole("checkbox").check();
            await page.getByRole("button", { name: /Continue/ }).click();
            //-- the company key, kept by a recovery code only
            await page.getByRole("button", { name: /recovery code only/i }).click();
            const code = (await page.locator("body").innerText()).match(/([A-Z0-9]{4}-){7}[A-Z0-9]{4}/)?.[0];
            expect(code, "a recovery code is shown").toBeTruthy();
            await page.getByRole("textbox").last().fill(code!.split("-").pop()!);
            await page.getByRole("button", { name: /Finish setup/ }).click();
            await page.waitForURL(/\/company/);
        });

        await test.step("the LiteLLM proxy and platform memory", async () => {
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
            //-- the model suggestions close before Save
            await page.getByText("Add a provider", { exact: true }).click();
            await page.getByRole("button", { name: /^Save/ }).click();
            await expect(page.getByText(/^valid$/i)).toBeVisible();

            await page.goto("/company/settings?sec=memory");
            await page.getByRole("button", { name: "Use platform storage" }).click();
            await expect(page.getByText(/^active$/i)).toBeVisible();
        });

        const pam = await test.step("hire a PM and an engineer, on a project", async () => {
            const pm = await hire(page, "Pam", "Project manager");
            const eli = await hire(page, "Eli", "Engineer");
            agents.push(pm, eli);
            await page.goto("/projects/new");
            await page.getByPlaceholder("marketing-site").fill("textkit");
            await page.getByPlaceholder("What should this project achieve? The team reads this first.").fill("textkit: a small, well-tested Python library of text helpers.");
            await page.getByRole("button", { name: /Eli/ }).click();
            await page.getByRole("button", { name: "Create project" }).click();
            await page.waitForURL(/\/projects\/[0-9a-f]{24}$/);
            return { pm, eli };
        });

        await test.step("a computer for each", async () => {
            for (const [agentId, name] of [[pam.pm, "e2e-pm"], [pam.eli, "e2e-engineer"]]) {
                machines.start(name, await addComputer(page, name));
                await expect(async () => {
                    await page.goto("/computers");
                    await expect(page.getByRole("row", { name: new RegExp(name) }).getByText(/^online$/i)).toBeVisible({ timeout: 5_000 });
                }).toPass({ timeout: 180_000, intervals: [5_000] });
                await assign(page, agentId, name);
            }
        });

        await test.step("the tenant owner gives Pam the order", async () => {
            await page.goto(`/team/${pam.pm}`);
            await page.getByRole("button", { name: "Message" }).click();
            await page.getByPlaceholder("Message Pam…").fill(ORDER);
            const sent = page.waitForResponse((response) => /\/agent\/\w+\/chat$/.test(new URL(response.url()).pathname) && response.request().method() === "POST");
            await page.getByPlaceholder("Message Pam…").press("Enter");
            expect((await sent).ok()).toBeTruthy();
        });

        await test.step("Pam hands in the order, built by Eli and reviewed", async () => {
            await waitForOrder(page, "REVIEW");
            await column(page, "REVIEW").locator("button.task-card").first().click();
            await expect(page.getByText(/^done$/i).first()).toBeVisible();
            await info.attach("order-handed-in.png", { body: await page.screenshot({ fullPage: true }), contentType: "image/png" });
        });

        await test.step("the tenant owner asks for changes", async () => {
            await page.getByRole("button", { name: "Request changes" }).click();
            await page.getByPlaceholder("What should change?").fill(CHANGES);
            //-- as a person would: the message has gone before they leave the page
            const sent = page.waitForResponse((response) => /\/agent\/\w+\/chat$/.test(new URL(response.url()).pathname) && response.request().method() === "POST");
            await page.getByRole("button", { name: "Send" }).last().click();
            expect((await sent).ok()).toBeTruthy();
            //-- the reopen is recorded before the message goes: the order leaves review (on a loaded board)
            await expect(async () => {
                await board(page);
                await expect(page.locator("button.task-card").first()).toBeVisible({ timeout: 10_000 });
                await expect(column(page, "REVIEW").locator("button.task-card")).toHaveCount(0, { timeout: 1_000 });
            }).toPass({ timeout: 120_000, intervals: [10_000] });
        });

        await test.step("Pam hands it in again, and the tenant owner accepts", async () => {
            await waitForOrder(page, "REVIEW");
            await column(page, "REVIEW").locator("button.task-card").first().click();
            await info.attach("order-handed-in-again.png", { body: await page.screenshot({ fullPage: true }), contentType: "image/png" });
            await page.getByRole("button", { name: "Accept result" }).click();
            await waitForOrder(page, "DONE");
        });

        await test.step("what Pam told the tenant owner", async () => {
            await page.goto(`/team/${pam.pm}`);
            await page.getByRole("button", { name: "Message" }).click();
            await expect(page.getByPlaceholder("Message Pam…")).toBeVisible();
            await info.attach("pam-chat.txt", { body: await page.locator("aside").last().innerText(), contentType: "text/plain" });
        });

        await test.step("the agents' logs show no broken step", async () => {
            for (const agentId of agents) {
                const log = agentLog(agentId);
                await info.attach(`agent-${agentId}.log`, { body: log, contentType: "text/plain" });
                for (const broken of BROKEN) expect(log, `${agentId}: ${broken}`).not.toMatch(broken);
            }
        });
    } finally {
        machines.stop();
        for (const agentId of agents) removeAgent(agentId);
    }
});
