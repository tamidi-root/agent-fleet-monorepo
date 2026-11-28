import { expect, test, type Page } from "@playwright/test";

import { CONSOLE_URL } from "../playwright.config";
import { signInConsole, signInWithNewCompany } from "../support/helpers.mjs";

//-- One company, built up through the screens: team, projects, settings, activities.
const owner = `console-${Date.now()}@example.com`;

const openCompany = async (page: Page) => {
    await signInConsole(page, CONSOLE_URL, owner);
    await page.locator("a.co").first().click();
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
        await page.locator("table").getByText("Minh").first().click();
        await page.getByRole("link", { name: /View detail/ }).click();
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

        await expect(page).toHaveURL(`${CONSOLE_URL}/projects/storefront`);
        await expect(page.getByRole("heading", { name: "Storefront" })).toBeVisible();
        await expect(page.getByText("Lan").first()).toBeVisible();
        await expect(page.getByText("Minh").first()).toBeVisible();

        await nav(page, "Projects");
        await expect(page.locator("table")).toContainText("Storefront");
        await expect(page.locator("table")).toContainText("Lan");
    });

    test("add knowledge and a channel to the project", async ({ page }) => {
        await openCompany(page);
        await page.goto(`${CONSOLE_URL}/projects/storefront`);

        await page.getByRole("tab", { name: "Knowledge" }).click();
        await page.getByRole("button", { name: "+ Add knowledge" }).click();
        await page.fill("#kn-n", "Coding guidelines");
        await page.getByRole("button", { name: "Add knowledge", exact: true }).click();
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

    test("company settings: AI provider key, budget, memory storage", async ({ page }) => {
        await openCompany(page);
        await page.goto(`${CONSOLE_URL}/company/settings?sec=ai`);
        await expect(page.getByRole("heading", { name: "Company settings" })).toBeVisible();

        await page.getByRole("button", { name: "Add key" }).first().click();
        await page.fill("#kd-key", "sk-ant-api03-e2e-test-key-9QwT");
        await page.getByRole("button", { name: "Save key" }).click();
        await expect(page.getByText(/sk-ant-…9QwT/)).toBeVisible();

        await page.goto(`${CONSOLE_URL}/company/settings?sec=memory`);
        await page.locator("input:visible").first().fill("consoleco-agent-memory");
        await page.getByRole("button", { name: "Use this storage" }).click();
        await expect(page.getByText("consoleco-agent-memory").first()).toBeVisible();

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
