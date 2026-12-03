import { expect, test, type Page } from "@playwright/test";
import { MongoClient } from "mongodb";

import { API_URL, CONSOLE_URL, E2E_DB } from "../playwright.config";
import { consoleApi, registerComputer, signInConsole, signInWithNewCompany } from "../support/helpers.mjs";

//-- One company, built up through the screens: team, projects, settings, activities.
const owner = `console-${Date.now()}@example.com`;

const openCompany = async (page: Page) => {
    await signInConsole(page, CONSOLE_URL, owner);
    await expect(page).toHaveURL(`${CONSOLE_URL}/company`);
};

const nav = (page: Page, name: string) => page.locator(".af-nav").getByRole("link", { name }).click();

test.describe.serial("company console", () => {
    test("set up a company (gmail.com as the mail domain)", async ({ page }) => {
        await signInWithNewCompany(page, CONSOLE_URL, { email: owner, company: "Console Co", domain: "gmail.com" });
        await expect(page.getByRole("heading", { name: "Console Co" })).toBeVisible();
    });

    test("the company setup comes before hiring: AI provider and memory storage (a computer can come later)", async ({ page }) => {
        await openCompany(page);
        await page.goto(`${CONSOLE_URL}/team/hire`);
        await expect(page.getByRole("heading", { name: "Finish setting up the company first" })).toBeVisible();
        await expect(page.getByRole("link", { name: "Set up" })).toHaveCount(2);
        await expect(page.locator("#nm")).toHaveCount(0);

        //-- the backend refuses too, not just the UI
        const { headers } = await consoleApi(API_URL, owner);
        const refused = await fetch(`${API_URL}/agent`, { method: "POST", headers, body: JSON.stringify({ name: "Early", role: "ENGINEER", skills: [], email: "early@gmail.com" }) });
        expect((await refused.json()).name).toBe("SETUP_INCOMPLETE");

        await page.goto(`${CONSOLE_URL}/company/settings?sec=ai`);
        await expect(page.getByRole("heading", { name: "Company settings" })).toBeVisible();
        await page.getByRole("button", { name: "Add key" }).first().click();
        await page.fill("#kd-key", "sk-ant-api03-e2e-test-key-9QwT");
        await page.getByRole("button", { name: "Save key" }).click();
        await expect(page.getByText(/sk-ant-…9QwT/)).toBeVisible();

        await page.goto(`${CONSOLE_URL}/company/settings?sec=memory`);
        //-- platform storage is preselected; your own AWS storage needs the AWS setup this environment doesn't have
        await expect(page.getByRole("radio", { name: /Platform storage/ })).toHaveAttribute("aria-checked", "true");
        await page.getByRole("radio", { name: /Your storage \(AWS S3\)/ }).click();
        await expect(page.getByText("Connecting through the AWS console isn't available in this environment.")).toBeVisible();
        await page.getByRole("radio", { name: /Platform storage/ }).click();
        await page.getByRole("button", { name: "Use platform storage" }).click();
        await expect(page.getByText("Memory storage set: Platform storage")).toBeVisible();
        await expect(page.getByText("Active", { exact: true })).toBeVisible();

        //-- no computer yet: setup is done, and hiring is open
        await page.goto(`${CONSOLE_URL}/company`);
        await expect(page.getByRole("heading", { name: "// Setup · 3 of 3" })).toBeVisible();
        await expect(page.getByText("Docker host, Kubernetes or AWS")).toHaveCount(0);
        await page.goto(`${CONSOLE_URL}/team/hire`);
        await expect(page.locator("#nm")).toBeVisible();
    });

    test("hire the secretary; a second one is not possible", async ({ page }) => {
        await openCompany(page);
        await nav(page, "Team");
        await expect(page).toHaveURL(`${CONSOLE_URL}/team`);
        await page.getByRole("link", { name: "+ Hire secretary" }).click();
        await expect(page.getByRole("heading", { name: "Hire a secretary" })).toBeVisible();

        await page.fill("#nm", "An");
        await expect(page.locator("#em")).toHaveValue("an@gmail.com");
        await page.fill("#pw", "mailbox-password");
        await page.getByRole("button", { name: "Hire secretary →" }).click();

        await expect(page).toHaveURL(/\/team\/[a-f0-9]{24}$/);
        await expect(page.getByRole("heading", { name: "An" })).toBeVisible();
        //-- hired with no computer in the company: it waits for one
        const { headers } = await consoleApi(API_URL, owner);
        const hired = await (await fetch(`${API_URL}/agent/${page.url().split("/").pop()}`, { headers })).json();
        expect(hired.status).toBe("NO_COMPUTER");

        await nav(page, "Team");
        await expect(page.getByText("Secretary", { exact: true }).first()).toBeVisible();
        await expect(page.getByText("No computer", { exact: true }).first()).toBeVisible();
        await expect(page.getByRole("button", { name: "+ Hire secretary" })).toBeDisabled();
    });

    test("hire a project manager and an engineer", async ({ page }) => {
        await openCompany(page);
        for (const [name, role] of [
            ["Lan", "Project manager"],
            ["Minh", "Engineer"],
        ]) {
            await page.goto(`${CONSOLE_URL}/team/hire`);
            await page.fill("#nm", name);
            await page.getByText(role, { exact: true }).first().click();
            await page.getByRole("button", { name: "Hire agent →" }).click();
            await expect(page).toHaveURL(/\/team\/[a-f0-9]{24}$/);
            await expect(page.getByRole("heading", { name })).toBeVisible();
        }

        await nav(page, "Team");
        await expect(page.locator("table")).toContainText("Lan");
        await expect(page.locator("table")).toContainText("Minh");

        //-- the company page counts them
        await nav(page, "Company");
        await expect(page.locator("a.tile").first()).toContainText("3");
    });

    test("work is asked for in the chat: no Give task on the Tasks tab", async ({ page }) => {
        await openCompany(page);
        await nav(page, "Team");
        await page.getByRole("link", { name: /^An/ }).first().click();
        await page.getByRole("tab", { name: "Tasks" }).click();
        await expect(page.getByText("To give An work, ask in the chat")).toBeVisible();
        await expect(page.getByRole("button", { name: /Give task/ })).toHaveCount(0);

        //-- Message opens the chat, and isn't shown while the chat is open
        await page.getByRole("button", { name: "Message", exact: true }).click();
        await expect(page).toHaveURL(/tab=chat/);
        await expect(page.getByRole("button", { name: "Message", exact: true })).toHaveCount(0);
    });

    test("edit an agent's profile and it persists", async ({ page }) => {
        await openCompany(page);
        await nav(page, "Team");
        //-- no side panel: the first column opens the agent; the last column holds its message button
        const row = page.locator("tr", { hasText: "Minh" });
        //-- Message opens the agent's chat
        await row.getByRole("button", { name: "Message Minh" }).click();
        await expect(page).toHaveURL(/\/team\/[a-f0-9]{24}\?tab=chat$/);
        await page.goBack();
        await row.getByRole("link", { name: /Minh/ }).click();
        await expect(page).toHaveURL(/\/team\/[a-f0-9]{24}$/);
        await expect(page.getByRole("heading", { name: "Minh" })).toBeVisible();

        const profile = page.locator("section", { has: page.locator("#c-profile") });
        await profile.getByRole("button", { name: "Edit" }).click();
        await page.fill("#p-pers", "Writes tests first.");
        await profile.getByRole("button", { name: "Save" }).click();
        await expect(profile.getByRole("button", { name: "Edit" })).toBeVisible();
        await page.reload();
        await expect(page.getByText("Writes tests first.")).toBeVisible();
    });

    test("create a project with the PM and the engineer", async ({ page }) => {
        await openCompany(page);
        await nav(page, "Projects");
        await expect(page.getByText("No projects yet.")).toBeVisible();
        await page.getByRole("link", { name: "+ New project" }).first().click();

        await page.fill("#pn", "Storefront");
        await page.fill("#pg", "Online store with cart and checkout.");
        await page.getByRole("radio", { name: /Lan/ }).click();
        await page.getByRole("button", { name: /Minh/ }).click();
        await expect(page.getByRole("button", { name: /Minh/ })).toHaveAttribute("aria-pressed", "true");
        await page.getByRole("button", { name: "Create project" }).click();

        await expect(page).toHaveURL(/\/projects\/[a-f0-9]{24}$/);
        await expect(page.getByRole("heading", { name: "Storefront" })).toBeVisible();
        await expect(page.getByText("Lan").first()).toBeVisible();
        await expect(page.getByText("Minh").first()).toBeVisible();

        await expect(page.getByText("Online store with cart and checkout.")).toBeVisible();

        await nav(page, "Projects");
        await expect(page.locator("table")).toContainText("Storefront");
        await expect(page.locator("table")).toContainText("Lan");
        //-- the goal is decrypted in the browser for the list too
        await expect(page.locator("table")).toContainText("Online store with cart and checkout.");
    });

    test("add knowledge; add connectors for the company and assign them to the project", async ({ page }) => {
        await openCompany(page);
        //-- knowledge has its own page now: not a tab of the project
        await nav(page, "Projects");
        await page.getByRole("link", { name: "Storefront" }).first().click();
        await expect(page.getByRole("tab", { name: "Overview" })).toBeVisible();
        await expect(page.getByRole("tab", { name: "Knowledge" })).toHaveCount(0);

        await nav(page, "Knowledge");
        await expect(page.getByText("No company knowledge yet.")).toBeVisible();
        await page.getByRole("button", { name: "+ Add knowledge" }).click();
        await page.fill("#kn-n", "Office hours");
        await page.fill("#kn-d", "9:00-18:00 ICT, Monday to Friday");
        await page.getByRole("button", { name: "Add knowledge", exact: true }).click();
        const companyItem = page.getByTestId("knowledge-item").filter({ hasText: "Office hours" });
        await expect(companyItem).toContainText("added by");

        await page.getByRole("tab", { name: /Project knowledge/ }).click();
        await page.getByRole("button", { name: "+ Add knowledge" }).click();
        await expect(page.getByRole("dialog").getByLabel("Project")).toHaveValue(/[a-f0-9]{24}/);
        await page.fill("#kn-n", "Coding guidelines");
        await page.getByRole("button", { name: "Add knowledge", exact: true }).click();
        await expect(page.getByTestId("knowledge-item").filter({ hasText: "Coding guidelines" })).toContainText("Storefront");
        //-- removing asks first
        await page.getByRole("button", { name: /Remove/ }).first().click();
        await expect(page.getByRole("dialog")).toContainText("Remove Coding guidelines?");
        await page.getByRole("dialog").getByRole("button", { name: "Cancel" }).click();
        await expect(page.getByText("Coding guidelines")).toBeVisible();

        //-- the company's connectors: the owner's approval, details sealed in the browser
        await nav(page, "Connectors");
        await expect(page.getByText("No connectors yet.")).toBeVisible();
        await page.getByRole("button", { name: "+ Add connector" }).click();
        await page.getByRole("dialog").getByRole("radio", { name: "GitHub" }).click();
        //-- the wizard: kind, where (the whole company: projects assign it below), who, then its details
        await page.getByRole("button", { name: "Next" }).click();
        await page.getByRole("radio", { name: /The whole company/ }).check();
        await page.getByRole("button", { name: "Next" }).click();
        await page.getByRole("button", { name: "Next" }).click();
        await page.fill("#cn-name", "GitHub");
        await page.fill("#cn-organization", "consoleco");
        await page.getByRole("button", { name: "Add connector", exact: true }).click();
        await expect(page).toHaveURL(/\/connectors\/[a-f0-9]{24}$/);
        await expect(page.getByText("consoleco", { exact: true })).toBeVisible();
        //-- edited later: its details and who may use it
        await page.getByRole("button", { name: "Edit", exact: true }).click();
        await page.fill("#cn-organization", "consoleco-dev");
        await page.getByRole("radio", { name: "Secretary: Read only" }).check();
        await page.getByRole("button", { name: "Save", exact: true }).click();
        await expect(page.getByText("consoleco-dev", { exact: true })).toBeVisible();
        await expect(page.getByText(/Secretary: Read only/)).toBeVisible();
        await page.getByRole("button", { name: "Edit", exact: true }).click();
        await page.fill("#cn-organization", "consoleco");
        await page.getByRole("button", { name: "Save", exact: true }).click();
        await expect(page.getByText("consoleco", { exact: true })).toBeVisible();
        await nav(page, "Connectors");
        await page.getByRole("button", { name: "+ Add connector" }).click();
        await page.getByRole("dialog").getByRole("radio", { name: "Slack" }).click();
        //-- the wizard: kind, where (the whole company: projects assign it below), who, then its details
        await page.getByRole("button", { name: "Next" }).click();
        await page.getByRole("radio", { name: /The whole company/ }).check();
        await page.getByRole("button", { name: "Next" }).click();
        await page.getByRole("button", { name: "Next" }).click();
        await page.fill("#cn-name", "Console Slack");
        await page.fill("#cn-workspace", "https://consoleco.slack.com");
        await page.getByRole("button", { name: "Add connector", exact: true }).click();
        await expect(page.getByText("https://consoleco.slack.com")).toBeVisible();
        await nav(page, "Connectors");
        await expect(page.getByTestId("connector-row")).toHaveCount(2);

        //-- the project assigns them, with its own repository and channel
        await nav(page, "Projects");
        await page.getByRole("link", { name: "Storefront" }).first().click();
        await page.getByRole("tab", { name: "Settings" }).click();
        await page.getByRole("button", { name: "+ Assign connector" }).click();
        await page.getByRole("dialog").getByRole("radio", { name: /GitHub/ }).click();
        await page.fill("#gr", "consoleco/storefront");
        await page.getByRole("button", { name: "Assign", exact: true }).click();
        await expect(page.getByText("consoleco/storefront · main").first()).toBeVisible();
        await page.getByRole("button", { name: "+ Assign connector" }).click();
        await page.getByRole("dialog").getByRole("radio", { name: /Console Slack/ }).click();
        await page.fill("#sc", "#storefront");
        await page.getByRole("button", { name: "Assign", exact: true }).click();
        await expect(page.getByTestId("project-connector")).toHaveCount(2);

        await page.reload();
        await page.getByRole("tab", { name: "Settings" }).click();
        await expect(page.getByText("consoleco/storefront · main").first()).toBeVisible();
        await expect(page.getByText("#storefront").first()).toBeVisible();

        //-- the projects list shows the repository, decrypted from the code host's settings
        await nav(page, "Projects");
        await expect(page.locator("table")).toContainText("consoleco/storefront");
        await page.getByRole("link", { name: "Storefront" }).first().click();
        await page.getByRole("tab", { name: "Settings" }).click();

        //-- the platform stores envelopes only: none of what was typed is in the database
        const client = await MongoClient.connect(E2E_DB);
        try {
            const db = client.db();
            const project = await db.collection("project").findOne({ name: "Storefront" });
            const stored = JSON.stringify([
                project,
                await db.collection("knowledgeitem").find({ projectId: project!._id }).toArray(),
                await db.collection("projectconnector").find({ projectId: project!._id }).toArray(),
                await db.collection("connector").find({}).toArray(),
                await db.collection("activity").find({ projectId: project!._id }).toArray(),
            ]);
            for (const typed of ["Online store", "Coding guidelines", "consoleco/storefront", "#storefront", "consoleco.slack.com"]) expect(stored).not.toContain(typed);
            expect(project!.goal).toMatchObject({ v: 1, wraps: [expect.objectContaining({ to: expect.any(String) })] });
        } finally {
            await client.close();
        }

        //-- editing replaces the project's settings whole
        await page.getByTestId("project-connector").filter({ hasText: "consoleco/storefront" }).getByRole("button", { name: "Edit", exact: true }).click();
        await page.fill("#gr", "consoleco/shop");
        await page.fill("#gb", "develop");
        await page.getByRole("dialog").getByRole("button", { name: "Save", exact: true }).click();
        await expect(page.getByText("consoleco/shop · develop").first()).toBeVisible();
        await page.reload();
        await page.getByRole("tab", { name: "Settings" }).click();
        await expect(page.getByText("consoleco/shop · develop").first()).toBeVisible();
        await expect(page.getByText("consoleco/storefront")).toHaveCount(0);
    });

    test("pause and resume the project", async ({ page }) => {
        await openCompany(page);
        await nav(page, "Projects");
        await page.getByRole("link", { name: "Storefront" }).first().click();
        await page.getByRole("tab", { name: "Settings" }).click();
        await page.getByRole("button", { name: "Pause project" }).click();
        await page.getByRole("dialog").getByRole("button", { name: "Pause project" }).click();
        await expect(page.getByText("Paused", { exact: true }).first()).toBeVisible();
        await page.getByRole("button", { name: "Resume project" }).click();
        await expect(page.getByText("Active", { exact: true }).first()).toBeVisible();
    });

    test("hire a new PM from New project preselects the role", async ({ page }) => {
        await openCompany(page);
        await page.goto(`${CONSOLE_URL}/projects/new`);
        await page.getByRole("link", { name: "Hire a new PM" }).click();
        await expect(page).toHaveURL(`${CONSOLE_URL}/team/hire?role=PROJECT_MANAGER`);
        await expect(page.getByRole("radio", { name: /Project manager/ })).toBeChecked();
    });

    test("upload an avatar when hiring", async ({ page }) => {
        await openCompany(page);
        await page.goto(`${CONSOLE_URL}/team/hire`);
        await page.fill("#nm", "Bao");
        await page.getByText("Engineer", { exact: true }).first().click();
        //-- a 1×1 PNG
        const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==", "base64");
        await page.locator("input[type=file]").setInputFiles({ name: "bao.png", mimeType: "image/png", buffer: png });
        await expect(page.locator("main img").first()).toHaveAttribute("src", /^blob:/);
        await page.getByRole("button", { name: "Hire agent →" }).click();
        await expect(page).toHaveURL(/\/team\/[a-f0-9]{24}$/);
        await page.reload();
        await expect(page.locator(".tav img").first()).toHaveAttribute("src", /localhost:2001\/public\/avatars\/agent\//);

        //-- the picture follows the agent onto projects: the member picker (a skill count, not the list), the
        //-- project's team, and the projects list
        const avatar = /localhost:2001\/public\/avatars\/agent\//;
        await nav(page, "Projects");
        await page.getByRole("link", { name: "Storefront" }).first().click();
        await page.getByRole("button", { name: "+ Add member" }).click();
        const pick = page.getByRole("dialog").getByRole("button", { name: /Bao/ });
        await expect(pick.locator("img")).toHaveAttribute("src", avatar);
        await expect(pick).toContainText(/\d+ skills?/);
        await pick.click();
        await page.getByRole("dialog").getByRole("button", { name: "Add to project" }).click();
        await expect(page.getByRole("dialog")).toHaveCount(0);
        await expect(page.locator(".kv", { hasText: "Bao" }).locator("img")).toHaveAttribute("src", avatar);
        await nav(page, "Projects");
        await expect(page.locator("tr", { hasText: "Storefront" }).locator(".av img")).toHaveAttribute("src", avatar);
    });

    test("company settings: memory storage and embeddings are defaults for agents set up from now on", async ({ page }) => {
        await openCompany(page);
        await page.goto(`${CONSOLE_URL}/company/settings?sec=memory`);
        await expect(page.getByText("Active", { exact: true })).toBeVisible();
        await expect(page.getByRole("heading", { name: "Agent memory" })).toHaveCount(0);

        //-- Change moves nothing; the current storage is marked; your own AWS storage needs the AWS setup this
        //-- environment doesn't have
        await page.getByRole("button", { name: "Change" }).click();
        await expect(page.getByText("For agents set up from now on; nothing moves.")).toBeVisible();
        await expect(page.getByRole("radio", { name: /Platform storage/ })).toContainText("Current");
        await expect(page.getByRole("radio", { name: /Your storage \(AWS S3\)/ })).toHaveAttribute("aria-checked", "true");
        await expect(page.getByText("Connecting through the AWS console isn't available in this environment.")).toBeVisible();
        await page.getByRole("button", { name: "Cancel" }).click();
        await expect(page.getByRole("button", { name: "Change" })).toBeVisible();

        //-- embeddings: edited in place; only an Anthropic key, so no AI provider can be picked and the list says why
        const embeddings = page.locator("section", { has: page.getByRole("heading", { name: "Embeddings" }) });
        await expect(embeddings.getByText("multilingual-e5-small")).toBeVisible();
        await embeddings.getByRole("button", { name: "Edit" }).click();
        const source = embeddings.getByRole("combobox", { name: "source" });
        await expect(source).toHaveValue("LOCAL");
        await expect(source.locator("option[disabled]")).toHaveText("AI provider: Anthropic has no embeddings API. Add OpenAI, Gemini or a LiteLLM proxy.");
        await expect(embeddings.getByRole("button", { name: "Save" })).toBeDisabled();
        await embeddings.getByRole("button", { name: "Cancel" }).click();
        await expect(source).toBeHidden();
    });

    test("an agent's memory tab: its storage and model; memory elsewhere can move to the company's storage", async ({ page }) => {
        await openCompany(page);
        const client = await MongoClient.connect(E2E_DB);
        try {
            const agents = client.db().collection("agent");
            const bao = (await agents.findOne({ name: "Bao", email: "bao@gmail.com" }))!;

            await page.goto(`${CONSOLE_URL}/team/${bao._id}?tab=memory`);
            await expect(page.getByRole("tab", { name: /Memory/ })).toHaveAttribute("aria-selected", "true");
            const storage = page.locator("section", { has: page.locator("#m-storage") });
            await expect(storage).toContainText("Platform storage");
            await expect(storage).toContainText("Connected");
            await expect(page.locator("section", { has: page.locator("#m-embed") })).toContainText("multilingual-e5-small");
            await expect(page.getByRole("button", { name: /Move to/ })).toHaveCount(0);

            //-- what the UI can't produce here (no AWS): Bao's memory in the company's own bucket from before
            const own = await client.db().collection("memorysetting").insertOne({
                tenantId: bao.tenantId,
                settingKey: `e2e-${Date.now()}`,
                provider: "AWS",
                bucket: "consoleco-old-memory",
                location: "ap-southeast-1",
                principal: "arn:aws:iam::123456789012:role/agent-memory",
                verifiedAt: Date.now(),
                embedSource: "LOCAL",
                embedModel: "multilingual-e5-small",
                embedDim: 384,
                createdAt: Date.now(),
                lastModified: Date.now(),
            });
            await agents.updateOne({ _id: bao._id }, { $set: { memorySettingId: String(own.insertedId) } });

            await page.reload();
            await expect(page.getByRole("tab", { name: /Memory/ })).toContainText("can move");
            await expect(storage).toContainText("AWS S3 · consoleco-old-memory");
            await page.getByRole("button", { name: "Move to Platform storage" }).click();
            const dialog = page.getByRole("dialog");
            await expect(dialog.getByRole("heading", { name: "Move Bao's memory to Platform storage" })).toBeVisible();
            //-- from the company's own bucket: nothing to tick, the platform can't delete there
            await expect(dialog.getByRole("checkbox")).toHaveCount(0);
            await expect(dialog.getByText("The platform can't delete anything in your bucket.")).toBeVisible();
            await page.keyboard.press("Escape");
            await expect(dialog).toBeHidden();

            //-- a finished move's notice stays until dismissed; the dismissal is kept on the server
            await client.db().collection("memorymove").insertOne({
                tenantId: bao.tenantId,
                agentId: bao._id,
                status: "DONE",
                deleteSource: false,
                fromSettingId: String(own.insertedId),
                toSettingId: String(own.insertedId),
                copiedObjects: 3,
                copiedBytes: 2048,
                finishedAt: new Date(),
                createdAt: Date.now(),
                lastModified: Date.now(),
            });
            await page.reload();
            await expect(storage.getByText(/Moved to/)).toBeVisible();
            await storage.getByRole("button", { name: "Dismiss" }).click();
            await expect(storage.getByText(/Moved to/)).toBeHidden();
            await page.reload();
            await expect(storage).toContainText("AWS S3 · consoleco-old-memory");
            await expect(storage.getByText(/Moved to/)).toHaveCount(0);

            //-- the tabs are links: Basic info by default
            await page.getByRole("tab", { name: "Basic info" }).click();
            await expect(page).toHaveURL(/\?tab=basic$/);
        } finally {
            await client.close();
        }
    });

    test("activities list what the owner did", async ({ page }) => {
        await openCompany(page);
        await nav(page, "Activities");
        await expect(page.getByRole("heading", { name: "Activities" })).toBeVisible();
        await page.getByRole("tab", { name: "All activities" }).click();
        await expect(page.getByText("created project").first()).toBeVisible();
        await expect(page.getByText("hired").first()).toBeVisible();
    });
});
