//-- A project's secrets, as the tenant owner keeps them in the console (design/project-secrets-plan.md): the Secrets tab
//-- (add, check the name, pick who reads, replace, remove), the value sealed before it leaves the browser, and a secret
//-- marked in a chat message shown masked until clicked. No agents' computers: only the console and the backend.
//--
//-- Needs: the local backend (apps/backend, its .env) and console running, Docker and a runtime image
//-- (FLEET_RUNTIME_IMAGE, default fleet-runtime:e2e): the chat opens once the agent has a key, made for its computer.
import { expect, test, type Page } from "@playwright/test";
import { computers, removeAgent } from "../lib/fleet-host.mjs";
import { database, newOwner } from "../lib/local.mjs";

const VALUE = "mongodb://nathan:e2e-Pa55word@mongo.example.test:27017/prochain?authSource=admin";
const SHOTS = process.env.E2E_SHOTS || "";
const IMAGE = process.env.FLEET_RUNTIME_IMAGE || "fleet-runtime:e2e";

const shot = async (page: Page, name: string) => {
    if (!SHOTS) return;
    //-- panels slide in: shot once they've settled
    await page.evaluate(() => Promise.all(document.getAnimations().map((animation) => animation.finished)));
    await page.screenshot({ path: `${SHOTS}/${name}.png`, fullPage: true });
};

const setUpCompany = async (page: Page) => {
    const owner = await newOwner("secrets");
    await page.goto("/login");
    await page.evaluate((session) => localStorage.setItem("af.console.session", JSON.stringify(session)), owner.session);
    await page.goto("/welcome");
    await page.getByRole("textbox").first().fill("E2E Secrets");
    await page.getByRole("checkbox").check();
    await page.getByRole("button", { name: /Continue/ }).click();
    await page.getByRole("button", { name: /recovery code only/i }).click();
    const code = (await page.locator("body").innerText()).match(/([A-Z0-9]{4}-){7}[A-Z0-9]{4}/)?.[0];
    expect(code, "a recovery code is shown").toBeTruthy();
    await page.getByRole("textbox").last().fill(code!.split("-").pop()!);
    await page.getByRole("button", { name: /Finish setup/ }).click();
    await page.waitForURL(/\/company/);

    //-- an AI provider (hiring needs one; no agent works here, so no proxy): Platform tokens, seeded; memory in the console
    const { client, db } = await database();
    try {
        const tenant = await db.collection("tenant").findOne({ ownerId: owner.userId });
        expect(tenant, "the company was made").toBeTruthy();
        const now = new Date();
        await db.collection("aiprovider").insertOne({ tenantId: tenant!._id, type: "PLATFORM", status: "VALID", models: ["claude-haiku-5-5"], priority: 0, createdAt: now, lastModified: now, __v: 0 });
    } finally {
        await client.close();
    }
    await page.goto("/company/settings?sec=memory");
    await page.getByRole("button", { name: "Use platform storage" }).click();
    await expect(page.getByText(/^active$/i)).toBeVisible();
    return owner;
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

const machines = computers(IMAGE);
const agents: string[] = [];
test.afterAll(() => {
    machines.stop();
    for (const agentId of agents) removeAgent(agentId);
});

test("the tenant owner keeps a project's secrets, and a secret in the chat stays masked", async ({ page }) => {
    //-- E2E_THEME=light: the same in the light theme
    if (process.env.E2E_THEME) await page.addInitScript((theme) => localStorage.setItem("af.theme", theme), process.env.E2E_THEME);
    const errors: string[] = [];
    page.on("pageerror", (error) => errors.push(error.message));
    //-- the Google sign-in button on /login only loads on allowed origins: not ours to check
    page.on("console", (message) => message.type() === "error" && !/accounts\.google\.com/.test(message.location().url) && errors.push(message.text()));

    await setUpCompany(page);
    const pam = await hire(page, "Pam", "Project manager");
    agents.push(pam);

    const projectId = await test.step("a project", async () => {
        await page.goto("/projects/new");
        await page.getByPlaceholder("marketing-site").fill("prochain");
        await page.getByPlaceholder("What should this project achieve? The team reads this first.").fill("Prochain: the ERP.");
        await page.getByRole("button", { name: "Create project" }).click();
        await page.waitForURL(/\/projects\/[0-9a-f]{24}$/);
        return page.url().split("/").pop() as string;
    });

    const secrets = page.getByRole("tabpanel");

    await test.step("the Secrets tab starts empty", async () => {
        await page.getByRole("tab", { name: "Secrets" }).click();
        await expect(secrets.getByText("No secrets yet.")).toBeVisible();
        await shot(page, "1-empty");
    });

    await test.step("a secret: its name checked, who reads it ticked, its value masked while typed", async () => {
        await secrets.getByRole("button", { name: "+ Add secret" }).click();
        const dialog = page.getByRole("dialog");
        await dialog.getByLabel("Name").fill("mongo-uri");
        await expect(dialog.getByText(/Use capital letters, digits and _/)).toBeVisible();
        await expect(dialog.getByRole("button", { name: "Add secret" })).toBeDisabled();
        await dialog.getByLabel("Name").fill("MONGO_NATHAN_URI");
        await dialog.getByLabel("Value").fill(VALUE);
        await dialog.getByLabel("Note").fill("prod, read-only");
        await dialog.getByLabel("Engineer").uncheck();
        await dialog.getByLabel("PM").uncheck();
        await expect(dialog.getByText("Tick at least one role.")).toBeVisible();
        await dialog.getByLabel("PM").check();
        await shot(page, "2-add-dialog");
        await dialog.getByRole("button", { name: "Add secret" }).click();
        await expect(dialog).toBeHidden();
        const row = secrets.getByTestId("project-secret");
        await expect(row).toHaveCount(1);
        await expect(row).toContainText("MONGO_NATHAN_URI");
        await expect(row).toContainText("prod, read-only");
        await expect(row).toContainText("Read by PM, secretary");
        await expect(row).toContainText("Set by you");
        await expect(page.locator("body")).not.toContainText(VALUE);
        await shot(page, "3-list");
    });

    await test.step("the platform keeps it sealed", async () => {
        const { client, db } = await database();
        try {
            const stored = (await db.collection("projectsecret").find({ name: "MONGO_NATHAN_URI" }).toArray()).find((row) => String(row.projectId) === projectId);
            expect(stored?.name).toBe("MONGO_NATHAN_URI");
            expect(stored?.roles).toEqual(["PROJECT_MANAGER"]);
            expect(Array.isArray(stored?.value?.wraps)).toBe(true);
            expect(JSON.stringify(stored)).not.toContain("e2e-Pa55word");
        } finally {
            await client.close();
        }
    });

    await test.step("its name can't be taken twice", async () => {
        await secrets.getByRole("button", { name: "+ Add secret" }).click();
        const dialog = page.getByRole("dialog");
        await dialog.getByLabel("Name").fill("MONGO_NATHAN_URI");
        await expect(dialog.getByText("This project already has a secret with this name.")).toBeVisible();
        await dialog.getByRole("button", { name: "Cancel" }).click();
    });

    await test.step("fewer readers without a new value: the tenant owner is told", async () => {
        await secrets.getByRole("button", { name: "Edit" }).click();
        const dialog = page.getByRole("dialog");
        await expect(dialog.getByLabel("Name")).toBeDisabled();
        await dialog.getByLabel("Engineer").check();
        await dialog.getByLabel("PM").uncheck();
        await expect(dialog.getByText(/keep it until you replace the value/)).toBeVisible();
        await shot(page, "4-edit-narrowed");
        await dialog.getByRole("button", { name: "Save" }).click();
        await expect(dialog).toBeHidden();
        await expect(secrets.getByTestId("project-secret")).toContainText("Read by Engineer, secretary");
    });

    await test.step("removed", async () => {
        await secrets.getByRole("button", { name: "Remove MONGO_NATHAN_URI" }).click();
        await page.getByRole("dialog").getByRole("button", { name: "Remove" }).click();
        await expect(secrets.getByText("No secrets yet.")).toBeVisible();
    });

    await test.step("a computer for Pam (her key opens the chat)", async () => {
        await page.goto("/computers");
        await page.getByRole("button", { name: "Add computer" }).click();
        await page.locator("input:visible").first().fill("e2e-secrets");
        await page.getByRole("button", { name: /Continue/ }).click();
        const command = page.getByText(/fleet-host register --token/).first();
        await expect(command).toBeVisible();
        machines.start("e2e-secrets", (await command.innerText()).trim());
        await expect(async () => {
            await page.goto("/computers");
            await expect(page.getByRole("row", { name: /e2e-secrets/ }).getByText(/^online$/i)).toBeVisible({ timeout: 5_000 });
        }).toPass({ timeout: 180_000, intervals: [5_000] });
        await page.goto(`/team/${pam}`);
        await page.getByRole("button", { name: "Assign computer" }).click();
        await page.getByText("e2e-secrets", { exact: true }).last().click();
        await page.getByRole("button", { name: "Save" }).click();
        //-- the key is made in this page once the computer is pinned; an open chat reads it when it opens
        await expect(async () => {
            await page.goto(`/team/${pam}`);
            await page.getByRole("button", { name: "Message" }).click();
            await expect(page.getByPlaceholder("Message Pam…")).toBeEnabled({ timeout: 10_000 });
        }).toPass({ timeout: 180_000, intervals: [5_000] });
    });

    await test.step("a secret marked in the chat shows masked until clicked", async () => {
        await page.goto(`/team/${pam}`);
        await page.getByRole("button", { name: "Message" }).click();
        const box = page.getByPlaceholder("Message Pam…");
        await box.fill("Pam, the prochain DB: [[MONGO_NATHAN_URI: e2e-chat-uri-123]] and the old one ||e2e-spoiler-456||");
        const sent = page.waitForResponse((response) => /\/agent\/\w+\/chat$/.test(new URL(response.url()).pathname) && response.request().method() === "POST");
        await box.press("Enter");
        expect((await sent).ok()).toBeTruthy();
        const chips = page.getByTestId("chat-secret");
        await expect(chips).toHaveCount(2);
        const chat = page.locator("aside").last();
        await expect(chat).not.toContainText("e2e-chat-uri-123");
        await expect(chat).not.toContainText("e2e-spoiler-456");
        await expect(chips.first()).toContainText("MONGO_NATHAN_URI");
        await shot(page, "5-chat-masked");
        await chips.first().click();
        await expect(chips.first()).toContainText("e2e-chat-uri-123");
        await expect(chips.first()).toHaveAttribute("aria-pressed", "true");
        await shot(page, "6-chat-revealed");
        await chips.first().click();
        await expect(chat).not.toContainText("e2e-chat-uri-123");
    });

    expect(errors.filter((error) => !/favicon|ResizeObserver|GSI_LOGGER|status of 403/.test(error)), "no errors in the page").toEqual([]);
});
