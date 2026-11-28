import { expect, test, type Page } from "@playwright/test";

import { ADMIN_URL, CONSOLE_URL } from "../playwright.config";
import { routeGoogle, signInConsole, signInWithNewCompany } from "../support/helpers.mjs";

const signInAdmin = async (page: Page) => {
    await routeGoogle(page);
    await page.goto(`${ADMIN_URL}/login`);
    await page.evaluate(() => localStorage.setItem("e2e.googleEmail", "root@tamidi.com"));
    await page.reload();
    await page.locator("[data-testid=google-button]").click();
    await expect(page).toHaveURL(`${ADMIN_URL}/`);
};

const nav = (page: Page, name: string) => page.locator(".af-nav").getByRole("link", { name }).click();
const tenantOwner = `tenant-${Date.now()}@example.com`;

test.describe.serial("platform admin", () => {
    test("a tenant signs up in the console", async ({ page }) => {
        await signInWithNewCompany(page, CONSOLE_URL, { email: tenantOwner, company: "Admin Seen Co", domain: "outlook.com" });
    });

    test("overview and tenants show the tenant, without tenant PII", async ({ page }) => {
        await signInAdmin(page);
        await expect(page.getByRole("heading", { name: "Overview" })).toBeVisible();

        await nav(page, "Tenants");
        await page.getByRole("searchbox").or(page.locator("input")).first().fill("admin seen");
        const row = page.locator("tr", { hasText: "Admin Seen Co" });
        await expect(row).toContainText(tenantOwner);
        await row.getByRole("link").first().click();
        await expect(page.getByRole("heading", { name: "Admin Seen Co" })).toBeVisible();
        await expect(page.getByText("outlook.com")).toBeVisible();
    });

    test("override a tenant limit", async ({ page }) => {
        await signInAdmin(page);
        await nav(page, "Tenants");
        await page.locator("tr", { hasText: "Admin Seen Co" }).getByRole("link").first().click();

        const limits = page.locator("section", { has: page.getByText("// Limits") });
        await limits.getByRole("button", { name: "Edit" }).click();
        await limits.locator("input").first().fill("40");
        await limits.getByRole("button", { name: "Save" }).click();
        await page.reload();
        await expect(page.locator("section", { has: page.getByText("// Limits") })).toContainText("40");
    });

    test("publish a new skill version", async ({ page }) => {
        await signInAdmin(page);
        await nav(page, "Skills");
        await expect(page.getByRole("heading", { name: "Skills" })).toBeVisible();
        await page.locator("tr", { hasText: "backend" }).getByRole("link", { name: "backend" }).click();
        await expect(page.getByRole("heading", { name: "backend" })).toBeVisible();

        await page.getByRole("button", { name: "+ New version" }).or(page.getByRole("link", { name: "+ New version" })).click();
        await expect(page).toHaveURL(`${ADMIN_URL}/skills/backend/versions/2`);
        await page.fill("#mdx", "# backend\n\nWrite API contract tests before opening a PR.\n");
        await page.fill("#cn", "Adds API contract tests before PR.");
        await page.getByRole("button", { name: "Publish v2" }).click();

        await expect(page).toHaveURL(`${ADMIN_URL}/skills/backend`);
        await expect(page.locator("tr", { hasText: "Adds API contract tests" })).toContainText("Current");
    });

    test("publishing keeps older versions active; deprecating is by hand", async ({ page }) => {
        await signInAdmin(page);
        await page.goto(`${ADMIN_URL}/skills/backend`);
        const v1 = page.locator("tr", { hasText: "First version." });
        const v2 = page.locator("tr", { hasText: "Adds API contract tests" });
        await expect(v2).toContainText("Current");
        await expect(v1).toContainText("Active");
        //-- the current version can't be deprecated
        await expect(v2.getByRole("button", { name: "Deprecate" })).toHaveCount(0);

        await v1.getByRole("button", { name: "Deprecate" }).click();
        await page.getByRole("dialog").getByRole("button", { name: "Deprecate" }).click();
        await expect(v1).toContainText("Deprecated");
        await page.reload();
        await expect(page.locator("tr", { hasText: "First version." })).toContainText("Deprecated");
    });

    test("view a published version in a dialog", async ({ page }) => {
        await signInAdmin(page);
        await page.goto(`${ADMIN_URL}/skills/backend`);
        //-- versions come first on the page
        await expect(page.locator("section.panel").first()).toContainText("// Versions");
        await expect(page.getByText("// Adoption", { exact: false })).toBeVisible();

        await page.locator("tr", { hasText: "Adds API contract tests" }).getByRole("button", { name: "View" }).click();
        const dialog = page.getByRole("dialog");
        await expect(dialog).toContainText("backend v2");
        await expect(dialog).toContainText("Write API contract tests before opening a PR.");
        await expect(page).toHaveURL(`${ADMIN_URL}/skills/backend?version=2`);
        await page.keyboard.press("Escape");
        await expect(dialog).toBeHidden();
        await expect(page).toHaveURL(`${ADMIN_URL}/skills/backend`);

        //-- linkable
        await page.goto(`${ADMIN_URL}/skills/backend?version=1`);
        await expect(page.getByRole("dialog")).toContainText("backend v1");
        await page.getByRole("dialog").getByRole("button", { name: "Close" }).click();
        await expect(page).toHaveURL(`${ADMIN_URL}/skills/backend`);
    });

    test("edit About in a dialog", async ({ page }) => {
        await signInAdmin(page);
        await page.goto(`${ADMIN_URL}/skills/backend`);
        const about = page.locator("section", { has: page.getByText("// About") });

        await about.getByRole("button", { name: "Edit" }).click();
        await page.getByRole("dialog").locator("#sn").fill("Backend engineering");
        await page.getByRole("dialog").getByRole("button", { name: "Save" }).click();
        await expect(page.getByRole("dialog")).toBeHidden();
        await expect(about).toContainText("Backend engineering");

        await about.getByRole("button", { name: "Edit" }).click();
        await page.getByRole("dialog").locator("#sn").fill("Something else");
        await page.getByRole("dialog").getByRole("button", { name: "Cancel" }).click();
        await page.reload();
        await expect(page.locator("section", { has: page.getByText("// About") })).toContainText("Backend engineering");
    });

    test("saving a draft goes back to the skill", async ({ page }) => {
        await signInAdmin(page);
        await page.goto(`${ADMIN_URL}/skills/backend`);
        await page.getByRole("button", { name: "+ New version" }).click();
        await expect(page).toHaveURL(`${ADMIN_URL}/skills/backend/versions/3`);
        await expect(page.getByText("// After publishing")).toHaveCount(0);
        await page.fill("#cn", "Draft note.");
        await page.getByRole("button", { name: "Save draft" }).click();
        await expect(page).toHaveURL(`${ADMIN_URL}/skills/backend`);
        await expect(page.locator("tr", { hasText: "Draft note." })).toContainText("Draft");
    });

    test("role defaults: edit, set a skill required, save", async ({ page }) => {
        await signInAdmin(page);
        await page.goto(`${ADMIN_URL}/skills?tab=defaults`);
        const card = page.locator("section", { has: page.getByText("// Default skills by role") });
        await card.getByRole("button", { name: "Edit" }).click();
        const cell = page.getByRole("button", { name: /^research for Engineer: / });
        //-- off → available → default → required
        await expect(cell).toHaveAccessibleName("research for Engineer: off");
        await cell.click();
        await expect(cell).toHaveAccessibleName("research for Engineer: available");
        await cell.click();
        await cell.click();
        await expect(cell).toHaveAccessibleName("research for Engineer: required");
        await card.getByRole("button", { name: "Save" }).click();
        await page.reload();
        await expect(page.getByLabel("research for Engineer: required")).toBeVisible();
    });

    test("an available skill is offered, unselected, in the console hire form", async ({ page }) => {
        await signInAdmin(page);
        await page.goto(`${ADMIN_URL}/skills?tab=defaults`);
        const card = page.locator("section", { has: page.getByText("// Default skills by role") });
        await card.getByRole("button", { name: "Edit" }).click();
        await page.getByRole("button", { name: "research for Project manager: off" }).click();
        await card.getByRole("button", { name: "Save" }).click();
        await expect(page.getByLabel("research for Project manager: available")).toBeVisible();

        await signInConsole(page, CONSOLE_URL, tenantOwner);
        await expect(page).toHaveURL(`${CONSOLE_URL}/company`);
        await page.goto(`${CONSOLE_URL}/team/hire?role=PROJECT_MANAGER`);
        const research = page.getByRole("button", { name: "research", exact: true });
        await expect(research).toHaveAttribute("aria-pressed", "false");
        await research.click();
        await expect(research).toHaveAttribute("aria-pressed", "true");
    });

    test("remove an unused skill, with a confirm", async ({ page }) => {
        await signInAdmin(page);
        await page.goto(`${ADMIN_URL}/skills/calendar`);
        await page.getByRole("button", { name: "Remove", exact: true }).click();
        await page.getByRole("dialog").getByRole("button", { name: "Remove", exact: true }).click();
        await expect(page).toHaveURL(`${ADMIN_URL}/skills`);
        await expect(page.locator("tbody")).not.toContainText("calendar");
    });

    test("system settings: change the member price", async ({ page }) => {
        await signInAdmin(page);
        await nav(page, "System settings");
        await expect(page.getByRole("heading", { name: "System settings" })).toBeVisible();
        const pricing = page.locator("section", { has: page.getByText("// Pricing") });
        await pricing.getByRole("button", { name: "Edit" }).click();
        await pricing.locator("input").first().fill("1.25");
        await pricing.getByRole("button", { name: "Save" }).click();
        await page.reload();
        await expect(page.locator("section", { has: page.getByText("// Pricing") })).toContainText("$1.25");
    });
});
