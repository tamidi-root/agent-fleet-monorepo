import { expect, test, type Page } from "@playwright/test";
import { readFileSync } from "fs";

import { ADMIN_URL, API_URL, CONSOLE_URL } from "../playwright.config";
import { completeSetup, routeGoogle, signInConsole, signInWithNewCompany } from "../support/helpers.mjs";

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
        await signInWithNewCompany(page, CONSOLE_URL, { email: tenantOwner, company: "Admin Seen Co" });
        await completeSetup(API_URL, tenantOwner);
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
        await expect(page.getByText(tenantOwner)).toBeVisible();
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

    test("role defaults: a tab per role, set a skill required, save", async ({ page }) => {
        await signInAdmin(page);
        await page.goto(`${ADMIN_URL}/skills?tab=defaults`);
        const card = page.getByRole("region", { name: "Role defaults" });
        const required = card.locator(".f", { has: page.getByText("Required", { exact: true }) });
        //-- read mode shows only the role's skills, as tags
        const research = required.locator(".tag").filter({ has: page.getByText("research", { exact: true }) });
        await card.getByRole("tab", { name: "Engineer" }).click();
        await expect(research).toHaveCount(0);
        await card.getByRole("button", { name: "Edit" }).click();
        //-- one role at a time: the others wait until it is saved or cancelled
        await expect(card.getByRole("tab", { name: "Secretary" })).toHaveAttribute("aria-disabled", "true");
        //-- a tag input: type a skill, Enter adds it
        await required.locator("input").fill("research");
        await required.locator("input").press("Enter");
        await card.getByRole("button", { name: "Save" }).click();
        //-- the saved state shows right away, and after a reload
        await expect(card.getByRole("button", { name: "Edit" })).toBeVisible();
        await expect(research).toHaveCount(1);
        await page.reload();
        await card.getByRole("tab", { name: "Engineer" }).click();
        await expect(research).toHaveCount(1);
    });

    test("a pack of optional skills ticks them all in the console hire form", async ({ page }) => {
        await signInAdmin(page);
        await page.goto(`${ADMIN_URL}/skills?tab=defaults`);
        const card = page.getByRole("region", { name: "Role defaults" });
        await card.getByRole("tab", { name: "Project manager" }).click();
        await card.getByRole("button", { name: "Edit" }).first().click();
        const optional = card.locator(".f", { has: page.getByText("Optional", { exact: true }) });
        const tag = (box: typeof optional, skillId: string) => box.locator(".tag").filter({ has: page.getByText(skillId, { exact: true }) });
        const pick = async (box: typeof optional, skillId: string) => {
            await box.getByRole("combobox").fill(skillId);
            await box.getByRole("combobox").press("Enter");
            await box.getByRole("combobox").press("Escape");
        };
        for (const skillId of ["research", "read-docs"]) if (!(await tag(optional, skillId).count())) await pick(optional, skillId);
        await card.getByRole("button", { name: "Save" }).click();
        //-- packs are added and edited in a dialog
        await card.getByRole("button", { name: "+ Add pack" }).click();
        const dialog = page.getByRole("dialog");
        await dialog.getByLabel("Name", { exact: true }).fill("Research kit");
        await pick(dialog, "research");
        await pick(dialog, "read-docs");
        await dialog.getByRole("button", { name: "Add pack", exact: true }).click();
        await expect(dialog).toHaveCount(0);
        const saved = card.locator(".packs li").filter({ hasText: "Research kit" });
        await expect(saved.getByRole("button", { name: "Edit" })).toBeVisible();
        await expect(tag(saved, "read-docs")).toHaveCount(1);

        await signInConsole(page, CONSOLE_URL, tenantOwner);
        await expect(page).toHaveURL(`${CONSOLE_URL}/company`);
        await page.goto(`${CONSOLE_URL}/team/hire?role=PROJECT_MANAGER`);
        const kit = page.getByRole("button", { name: "Research kit", exact: true });
        const research = page.getByRole("button", { name: "research", exact: true });
        const docs = page.getByRole("button", { name: "read-docs", exact: true });
        await expect(research).toHaveAttribute("aria-pressed", "false");
        await kit.click();
        await expect(kit).toHaveAttribute("aria-pressed", "true");
        await expect(research).toHaveAttribute("aria-pressed", "true");
        await expect(docs).toHaveAttribute("aria-pressed", "true");
        await kit.click();
        await expect(research).toHaveAttribute("aria-pressed", "false");
        await expect(docs).toHaveAttribute("aria-pressed", "false");
    });

    test("remove an unused skill, with a confirm", async ({ page }) => {
        await signInAdmin(page);
        await page.goto(`${ADMIN_URL}/skills/calendar`);
        await page.getByRole("button", { name: "Remove", exact: true }).click();
        await page.getByRole("dialog").getByRole("button", { name: "Remove", exact: true }).click();
        await expect(page).toHaveURL(`${ADMIN_URL}/skills`);
        await expect(page.locator("tbody")).not.toContainText("calendar");
    });

    test("export the catalog as a zip of skill files", async ({ page }) => {
        await signInAdmin(page);
        await page.goto(`${ADMIN_URL}/skills`);
        const downloading = page.waitForEvent("download");
        await page.getByRole("button", { name: "Export", exact: true }).click();
        const download = await downloading;

        expect(download.suggestedFilename()).toMatch(/^skills-\d{4}-\d{2}-\d{2}\.zip$/);
        const zip = readFileSync(await download.path()).toString("utf8");
        expect(zip.startsWith("PK")).toBe(true);
        expect(zip).toContain("skills/backend.json");
        expect(zip).toContain('"skillId": "backend"');
        await expect(page.getByText(/skills exported\./)).toBeVisible();
    });

    test("import skill files: new ones created, changed ones get a version, the same ones skipped", async ({ page }) => {
        await signInAdmin(page);
        await page.goto(`${ADMIN_URL}/skills`);
        const file = (name: string, content: unknown) => ({ name, mimeType: "application/json", buffer: Buffer.from(typeof content === "string" ? content : JSON.stringify(content)) });
        const imported = { skillId: "import-check", displayName: "Import check", description: "Checks the import.", instructions: "## Import check\n\nOne.\n" };
        const files = [
            file("import-check.json", imported),
            file("backend.json", { skillId: "backend", displayName: "Backend", description: "Backend work.", instructions: "## Backend\n\nImported instructions.\n" }),
            file("broken.json", "{"),
        ];

        await page.locator("input[type=file]").setInputFiles(files);
        const dialog = page.getByRole("dialog");
        await expect(dialog.getByRole("status")).toContainText("1 created, 1 updated, 0 unchanged, 1 failed.");
        await expect(dialog.locator("tr", { hasText: "import-check" })).toContainText("Created, v1 published");
        await expect(dialog.locator("tr", { hasText: "backend" })).toContainText(/v\d+ published/);
        await expect(dialog.locator("tr", { hasText: "broken.json" })).toContainText("Not a JSON file");
        await dialog.getByRole("button", { name: "Close" }).click();
        await expect(page.locator("tr", { hasText: "import-check" })).toContainText("v1");

        //-- the same file again changes nothing
        await page.locator("input[type=file]").setInputFiles([file("import-check.json", imported)]);
        await expect(dialog.getByRole("status")).toContainText("0 created, 0 updated, 1 unchanged, 0 failed.");
        await expect(dialog.locator("tr", { hasText: "import-check" })).toContainText("Unchanged");
    });

    test("system settings: tabs, Limits first", async ({ page }) => {
        await signInAdmin(page);
        await nav(page, "System settings");
        await expect(page.getByRole("heading", { name: "System settings" })).toBeVisible();
        await expect(page.getByRole("tab", { name: "Limits" })).toHaveAttribute("aria-selected", "true");
        const panel = page.getByRole("tabpanel");
        await expect(panel).toContainText("// Tenant limits");
        await expect(panel).toContainText("// Default rate limits");
        //-- a plain 1, the rule is in the footnote
        await expect(panel.locator(".kv", { hasText: "secretaries per tenant" }).locator(".val")).toHaveText("1");
        await expect(panel).toContainText("Secretaries per tenant is fixed at 1.");

        await page.getByRole("tab", { name: "Pricing" }).click();
        await expect(page).toHaveURL(`${ADMIN_URL}/settings?tab=pricing`);
        await expect(panel).toContainText("By day on a 30-day month. Members: each day they were active; days spent deactivated aren't billed.");
        //-- proration is a rule in code, not a setting
        await expect(panel.locator(".kv")).toHaveCount(4);
        await expect(panel.locator(".kv", { hasText: "quote ratio" })).toContainText("1 USD = 26,000 VND");
        await expect(panel).not.toContainText(/^proration/im);

        await page.getByRole("tab", { name: "Billing" }).click();
        await expect(page).toHaveURL(`${ADMIN_URL}/settings?tab=billing`);
        await expect(panel).toContainText("// Invoicing");
        await expect(panel).toContainText("// Payout account");
        await expect(panel).toContainText("// E-invoice");
        await page.reload();
        await expect(page.getByRole("tab", { name: "Billing" })).toHaveAttribute("aria-selected", "true");
    });

    test("system settings: change the member price", async ({ page }) => {
        await signInAdmin(page);
        await page.goto(`${ADMIN_URL}/settings?tab=pricing`);
        const panel = page.getByRole("tabpanel");
        await panel.getByRole("button", { name: "Edit" }).click();
        await panel.locator("#p1").fill("1.25");
        await panel.getByRole("button", { name: "Save" }).click();
        await expect(panel.getByRole("button", { name: "Edit" })).toBeVisible();
        await page.reload();
        await expect(panel.locator(".kv", { hasText: "per team member" })).toContainText("$1.25");
    });

    test("system settings: quote currency and ratio", async ({ page }) => {
        await signInAdmin(page);
        await page.goto(`${ADMIN_URL}/settings?tab=pricing`);
        const panel = page.getByRole("tabpanel");
        await panel.getByRole("button", { name: "Edit" }).click();
        await expect(panel.locator("#p4")).toHaveValue("26000");
        //-- not a number: rejected, nothing saved
        await panel.locator("#p4").fill("abc");
        await panel.getByRole("button", { name: "Save" }).click();
        await expect(page.getByText("quote ratio (per 1 USD): the value isn't valid.")).toBeVisible();
        await panel.locator("#p3").fill("eur");
        await panel.locator("#p4").fill("25,500");
        await panel.getByRole("button", { name: "Save" }).click();
        await expect(panel.locator(".kv", { hasText: "quote currency" })).toContainText("EUR");
        await page.reload();
        await expect(panel.locator(".kv", { hasText: "quote ratio" })).toContainText("1 USD = 25,500 EUR");
    });

    test("system settings: edit limits, both groups saved together", async ({ page }) => {
        await signInAdmin(page);
        await page.goto(`${ADMIN_URL}/settings`);
        const panel = page.getByRole("tabpanel");
        await panel.getByRole("button", { name: "Edit" }).click();
        await panel.locator("#t2").fill("12");
        await panel.locator("#r2").fill("500k");
        await panel.getByRole("button", { name: "Save" }).click();
        await page.reload();
        await expect(panel.locator(".kv", { hasText: "max computers per tenant" })).toContainText("12");
        await expect(panel.locator(".kv", { hasText: "tokens / min per tenant" })).toContainText("500k");
    });

    test("system settings: edit invoicing, cancel discards; switching tabs leaves edit mode", async ({ page }) => {
        await signInAdmin(page);
        await page.goto(`${ADMIN_URL}/settings?tab=billing`);
        //-- the Billing tab's own fields; the payout account and e-invoice groups follow (billing.spec.ts)
        const panel = page.getByRole("tabpanel").locator(".grp", { has: page.getByText("// Invoicing") });
        await panel.getByRole("button", { name: "Edit" }).click();
        await panel.locator("#b3").fill("billing@tamidi.com");
        await panel.locator("#b5").fill("15");
        await panel.getByRole("button", { name: "Save" }).click();
        await page.reload();
        await expect(panel.locator(".kv", { hasText: "billing email" })).toContainText("billing@tamidi.com");
        await expect(panel.locator(".kv", { hasText: "invoice day" })).toContainText("15th of month");

        await panel.getByRole("button", { name: "Edit" }).click();
        await panel.locator("#b3").fill("nope@tamidi.com");
        await panel.getByRole("button", { name: "Cancel" }).click();
        await expect(panel.locator(".kv", { hasText: "billing email" })).toContainText("billing@tamidi.com");

        await panel.getByRole("button", { name: "Edit" }).click();
        await page.getByRole("tab", { name: "Limits" }).click();
        const limits = page.getByRole("tabpanel");
        await expect(limits.locator("input")).toHaveCount(0);
        await expect(limits.getByRole("button", { name: "Edit" })).toBeVisible();
    });

});
