//-- The tenant owner gives the PM a coding task and sees it through, as a person would in the console: a new company,
//-- its AI provider and memory, a PM and an engineer on a project, each on a computer of its own (fleet-host from
//-- source on a local runtime image), the order, the PM's hand-in, a change request, and acceptance. A big order waits
//-- for the tenant owner's go on the PM's plan.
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

//-- more than an hour of agent work: the plan waits for the tenant owner's go
const BIG_ORDER =
    "Hi Pam, please get textkit v1.0 built, a full release: a Python package `textkit` with slugify, word_count, sentence splitting, " +
    "Vietnamese and German transliteration tables, a readability score (Flesch), keyword extraction (TF-IDF over a folder of .txt files), " +
    "a `textkit` command-line tool with a subcommand for each, pytest tests for all of it at 90% coverage, type hints checked with mypy, " +
    "packaging for PyPI with a changelog, and a docs site built with mkdocs. There is no git repo yet, so Eli can make one in his working folder.";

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

//-- a new company with the LiteLLM proxy and platform memory, Pam (PM) and Eli (engineer) on the textkit project, each on a
//-- computer of its own
const company = async (page: Page, machines: ReturnType<typeof computers>, agents: string[]) => {
    const owner = await newOwner("order");
    test.info().annotations.push({ type: "owner", description: owner.email }, { type: "fleet-host", description: machines.root });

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

    const team = await test.step("hire a PM and an engineer, on a project", async () => {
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
        for (const [agentId, name] of [[team.pm, "e2e-pm"], [team.eli, "e2e-engineer"]]) {
            machines.start(name, await addComputer(page, name));
            await expect(async () => {
                await page.goto("/computers");
                await expect(page.getByRole("row", { name: new RegExp(name) }).getByText(/^online$/i)).toBeVisible({ timeout: 5_000 });
            }).toPass({ timeout: 180_000, intervals: [5_000] });
            await assign(page, agentId, name);
        }
    });
    return team;
};

//-- the tenant owner's message to Pam, sent once the console has taken it
const tellPam = async (page: Page, pm: string, text: string) => {
    await page.goto(`/team/${pm}`);
    await page.getByRole("button", { name: "Message" }).click();
    await page.getByPlaceholder("Message Pam…").fill(text);
    const sent = page.waitForResponse((response) => /\/agent\/\w+\/chat$/.test(new URL(response.url()).pathname) && response.request().method() === "POST");
    await page.getByPlaceholder("Message Pam…").press("Enter");
    expect((await sent).ok()).toBeTruthy();
};

//-- what Pam has said in the tenant owner's chat
const pamChat = async (page: Page, pm: string) => {
    await page.goto(`/team/${pm}`);
    await page.getByRole("button", { name: "Message" }).click();
    await expect(page.getByPlaceholder("Message Pam…")).toBeVisible();
    return page.locator("aside").last().innerText();
};

const logsAreClean = async (agents: string[]) => {
    for (const agentId of agents) {
        const log = agentLog(agentId);
        for (const broken of BROKEN) expect(log, `${agentId}: ${broken}`).not.toMatch(broken);
    }
};

//-- the agents' logs, kept with the report whether the test passed or not (their containers are removed after)
const keepLogs = async (agents: string[]) => {
    let spent = 0;
    for (const agentId of agents) {
        const log = agentLog(agentId);
        await test.info().attach(`agent-${agentId}.log`, { body: log, contentType: "text/plain" });
        //-- what the model calls cost, as the runtime logs them ("llm <step> <model>: … $0.1234")
        for (const [, usd] of log.matchAll(/\] llm .*\$(\d+\.\d+)$/gm)) spent += Number(usd);
    }
    test.info().annotations.push({ type: "model cost", description: `$${spent.toFixed(2)}` });
    console.log(`${test.info().title}: model cost $${spent.toFixed(2)}`);
};

test("the tenant owner gives the PM a coding task and sees it through", async ({ page }, info) => {
    const machines = computers(IMAGE);
    const agents: string[] = [];
    try {
        const pam = await company(page, machines, agents);

        await test.step("the tenant owner gives Pam the order", () => tellPam(page, pam.pm, ORDER));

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
            await info.attach("pam-chat.txt", { body: await pamChat(page, pam.pm), contentType: "text/plain" });
        });

        await test.step("the agents' logs show no broken step", () => logsAreClean(agents));
    } finally {
        await keepLogs(agents);
        machines.stop();
        for (const agentId of agents) removeAgent(agentId);
    }
});

test("a big order waits for the tenant owner's go on the PM's plan", async ({ page }, info) => {
    const machines = computers(IMAGE);
    const agents: string[] = [];
    try {
        const pam = await company(page, machines, agents);

        await test.step("the tenant owner gives Pam a big order", () => tellPam(page, pam.pm, BIG_ORDER));

        await test.step("Pam sends her plan and the order waits for the go", async () => {
            await waitForOrder(page, "BLOCKED");
            //-- in the tenant owner's language (they wrote in English), with the go as an option
            let chat = "";
            await expect(async () => {
                chat = await pamChat(page, pam.pm);
                expect(chat).toMatch(/plan/i);
                expect(chat).toMatch(/go ahead/i);
            }).toPass({ timeout: 60_000, intervals: [5_000] });
            await info.attach("pam-plan.txt", { body: chat, contentType: "text/plain" });
        });

        await test.step("the tenant owner says go, and the work starts", async () => {
            await tellPam(page, pam.pm, "Go ahead.");
            await expect(async () => {
                await board(page);
                await expect(page.locator("button.task-card").first()).toBeVisible({ timeout: 10_000 });
                await expect(column(page, "BLOCKED").locator("button.task-card")).toHaveCount(0, { timeout: 1_000 });
            }).toPass({ timeout: 10 * 60_000, intervals: [15_000] });
            //-- the work went to Eli: the order (at work, waiting on its parts) has a subtask
            await expect(async () => {
                await board(page);
                await column(page, "IN_PROGRESS").locator("button.task-card").first().click({ timeout: 10_000 });
                await expect(page.getByText(/^Subtasks \(\d+\)$/)).toBeVisible({ timeout: 10_000 });
            }).toPass({ timeout: 5 * 60_000, intervals: [15_000] });
            await info.attach("plan-approved.png", { body: await page.screenshot({ fullPage: true }), contentType: "image/png" });
        });

        await test.step("the agents' logs show no broken step", () => logsAreClean(agents));
    } finally {
        await keepLogs(agents);
        machines.stop();
        for (const agentId of agents) removeAgent(agentId);
    }
});

//-- a page Eli shows in his browser: the report to the tenant owner carries his screenshot as an image, not only its name
const PAGE_ORDER =
    "Hi Pam, please get a one-page site built: index.html with the heading 'Textkit' and one sentence about it. There is no git repo, " +
    "so Eli can make one in his working folder. Have Eli open the page in his browser and keep a screenshot of it as evidence, and send " +
    "me that screenshot with the result.";

test("the report shows the screenshots it speaks of", async ({ page }, info) => {
    const machines = computers(IMAGE);
    const agents: string[] = [];
    try {
        const pam = await company(page, machines, agents);

        await test.step("the tenant owner gives Pam the order", () => tellPam(page, pam.pm, PAGE_ORDER));

        await test.step("Pam hands it in", () => waitForOrder(page, "REVIEW"));

        await test.step("a screenshot in the hand-in opens full size, like one in the chat", async () => {
            await column(page, "REVIEW").locator("button.task-card").first().click();
            const order = page.getByRole("dialog").last();
            const shot = order.locator("button[style*='zoom-in']").filter({ has: page.locator("img") }).first();
            await expect(shot).toBeAttached({ timeout: 30_000 });
            //-- a part's evidence is folded in the order's hand-in: open its fold first, as a person would
            if (!(await shot.isVisible())) await shot.locator("xpath=ancestor::details[1]/summary").click();
            await shot.click();
            const preview = page.getByRole("dialog", { name: /\.(png|jpe?g)$/i });
            await expect(preview).toBeVisible();
            await info.attach("hand-in-screenshot-preview.png", { body: await page.screenshot(), contentType: "image/png" });
            await page.keyboard.press("Escape");
            await expect(preview).toBeHidden();
        });

        await test.step("Pam's report in the chat comes with the screenshot", async () => {
            await expect(async () => {
                await pamChat(page, pam.pm);
                await expect(page.locator("aside").last().locator("img").first()).toBeVisible({ timeout: 5_000 });
            }).toPass({ timeout: 180_000, intervals: [15_000] });
            await info.attach("pam-chat-with-screenshot.png", { body: await page.screenshot({ fullPage: true }), contentType: "image/png" });
            await info.attach("pam-chat.txt", { body: await page.locator("aside").last().innerText(), contentType: "text/plain" });
        });

        await test.step("the agents' logs show no broken step", () => logsAreClean(agents));
    } finally {
        await keepLogs(agents);
        machines.stop();
        for (const agentId of agents) removeAgent(agentId);
    }
});

//-- the main loop never waits on slow work: while Pam reviews Eli's part (on her worker), a chat to her is taken at once
const logTime = (line: string) => line.match(/^\[(\d\d):(\d\d):(\d\d)\]/)!.slice(1).reduce((seconds, part) => seconds * 60 + Number(part), 0);
const logLine = (agentId: string, pattern: RegExp, after = 0) =>
    agentLog(agentId).split("\n").find((line) => pattern.test(line) && /^\[\d\d:\d\d:\d\d\]/.test(line) && logTime(line) >= after);

test("the tenant owner's chat is taken while the PM reviews", async ({ page }) => {
    const machines = computers(IMAGE);
    const agents: string[] = [];
    try {
        const { pm, eli } = await company(page, machines, agents);

        await test.step("the tenant owner gives Pam the order", () => tellPam(page, pm, ORDER));

        await test.step("Eli hands in his part, and Pam reviews it", () =>
            expect.poll(() => !!logLine(eli, /\] handed in task /), { timeout: AGENT_WORK_MS, intervals: [2_000] }).toBe(true));

        await test.step("the tenant owner writes to Pam during her review, and she takes it before the review ends", async () => {
            const handedIn = logTime(logLine(eli, /\] handed in task /)!);
            await tellPam(page, pm, "Quick one while you work: what is 7 times 6? Just the number.");
            await expect.poll(() => !!logLine(pm, /\] reviewed Eli's task /), { timeout: 15 * 60_000, intervals: [2_000] }).toBe(true);
            await expect.poll(() => !!logLine(pm, /\] turn \w+: replied/, handedIn), { timeout: 5 * 60_000, intervals: [2_000] }).toBe(true);
            const taken = logLine(pm, /\] internal: a message for session /, handedIn)!;
            const reviewed = logLine(pm, /\] reviewed Eli's task /)!;
            expect(logTime(taken), `${taken}\n${reviewed}`).toBeLessThan(logTime(reviewed));
        });

        await test.step("the agents' logs show no broken step", () => logsAreClean(agents));
    } finally {
        await keepLogs(agents);
        machines.stop();
        for (const agentId of agents) removeAgent(agentId);
    }
});

//-- the tenant owner's word in the chat settles the work: no button clicked in the console
test("the tenant owner says it is good in the chat, and the order is done", async ({ page }) => {
    const machines = computers(IMAGE);
    const agents: string[] = [];
    try {
        const pam = await company(page, machines, agents);

        await test.step("the tenant owner gives Pam the order", () => tellPam(page, pam.pm, ORDER));

        await test.step("Pam hands it in", () => waitForOrder(page, "REVIEW"));

        await test.step("the tenant owner tells Pam it is good, and it is done", async () => {
            await tellPam(page, pam.pm, "Looks good, thanks. Mark it done.");
            await waitForOrder(page, "DONE");
        });

        await test.step("the agents' logs show no broken step", () => logsAreClean(agents));
    } finally {
        await keepLogs(agents);
        machines.stop();
        for (const agentId of agents) removeAgent(agentId);
    }
});
