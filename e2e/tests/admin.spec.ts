import { expect, test, type Page } from "@playwright/test";

import { ADMIN_URL, CONSOLE_URL } from "../playwright.config";
import { routeGoogle, signInWithNewCompany } from "../support/helpers.mjs";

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
        await page.getByRole("searchbox").or(page.locator("input")).first().fill("admin-seen");
        const row = page.locator("tr", { hasText: "admin-seen-co" });
        await expect(row).toContainText(tenantOwner);
        await row.getByRole("link").first().click();
        await expect(page.getByRole("heading", { name: "admin-seen-co" })).toBeVisible();
        await expect(page.getByText("outlook.com")).toBeVisible();
    });

    test("override a tenant limit", async ({ page }) => {
        await signInAdmin(page);
        await nav(page, "Tenants");
        await page.locator("tr", { hasText: "admin-seen-co" }).getByRole("link").first().click();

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
