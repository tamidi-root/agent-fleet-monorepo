import { expect, test, type Page } from "@playwright/test";

import { CONSOLE_URL } from "../playwright.config";
import { signInConsole, signInWithNewCompany } from "../support/helpers.mjs";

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

    test("edit an agent's profile and it persists", async ({ page }) => {
        await openCompany(page);
        await nav(page, "Team");
        //-- no side panel: the first column opens the agent; the last column holds its message button
        const row = page.locator("tr", { hasText: "Minh" });
        await expect(row.getByRole("button", { name: "Message Minh" })).toBeDisabled();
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

        await nav(page, "Projects");
        await expect(page.locator("table")).toContainText("Storefront");
        await expect(page.locator("table")).toContainText("Lan");
    });

    test("add knowledge and a channel to the project", async ({ page }) => {
        await openCompany(page);
        await nav(page, "Projects");
        await page.getByRole("link", { name: "Storefront" }).first().click();

        await page.getByRole("tab", { name: "Knowledge" }).click();
        await page.getByRole("button", { name: "+ Add knowledge" }).click();
        await page.fill("#kn-n", "Coding guidelines");
        await page.getByRole("button", { name: "Add knowledge", exact: true }).click();
        await expect(page.getByText("Coding guidelines")).toBeVisible();
        //-- removing asks first
        await page.getByRole("button", { name: /Remove/ }).first().click();
        await expect(page.getByRole("dialog")).toContainText("Remove Coding guidelines?");
        await page.getByRole("dialog").getByRole("button", { name: "Cancel" }).click();
        await expect(page.getByText("Coding guidelines")).toBeVisible();

        await page.getByRole("tab", { name: "Settings" }).click();
        await page.getByRole("button", { name: "+ Add channel" }).click();
        await page.getByRole("dialog").getByRole("radio", { name: "GitHub" }).click();
        await page.getByRole("dialog").locator("input").first().fill("consoleco/storefront");
        await page.getByRole("button", { name: "Add channel", exact: true }).click();
        await expect(page.getByText("consoleco/storefront").first()).toBeVisible();

        await page.reload();
        await page.getByRole("tab", { name: "Settings" }).click();
        await expect(page.getByText("consoleco/storefront").first()).toBeVisible();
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
        //-- a 1×1 PNG
        const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==", "base64");
        await page.locator("input[type=file]").setInputFiles({ name: "bao.png", mimeType: "image/png", buffer: png });
        await expect(page.locator("main img").first()).toHaveAttribute("src", /^blob:/);
        await page.getByRole("button", { name: "Hire agent →" }).click();
        await expect(page).toHaveURL(/\/team\/[a-f0-9]{24}$/);
        await page.reload();
        await expect(page.locator(".tav img").first()).toHaveAttribute("src", /localhost:2001\/public\/avatars\/agent\//);
    });

    test("company settings: AI provider key, budget, memory storage", async ({ page }) => {
        await openCompany(page);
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

        //-- switching to your own storage: confirm, delete the platform copy (on by default), link AWS
        await page.getByRole("button", { name: "Switch storage" }).click();
        const dialog = page.getByRole("dialog");
        await expect(dialog.getByRole("heading", { name: "Switch to Your storage (AWS S3)" })).toBeVisible();
        await expect(dialog.getByRole("checkbox", { name: "Delete the memory from platform storage once it is copied" })).toBeChecked();
        await expect(dialog.getByText("Connecting through the AWS console isn't available in this environment.")).toBeVisible();
        await page.keyboard.press("Escape");
        await expect(dialog).toBeHidden();

        //-- embeddings: only an Anthropic key, so the provider option says why it can't be picked
        await expect(page.getByRole("radio", { name: /Local model/ })).toHaveAttribute("aria-checked", "true");
        await expect(page.getByRole("radio", { name: /Your AI provider/ })).toBeDisabled();
        await expect(page.getByText("Anthropic has no embeddings API. Add OpenAI, Gemini or a LiteLLM proxy.")).toBeVisible();

        //-- setup on the company page follows
        await nav(page, "Company");
        await expect(page.getByRole("heading", { name: "// Setup · 3 of 4" })).toBeVisible();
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
