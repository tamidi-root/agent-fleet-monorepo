import { expect, test, type Page } from "@playwright/test";
import { ADMIN_URL, API_URL, CONSOLE_URL } from "../playwright.config";
import { completeSetup, routeGoogle, signInWithNewCompany } from "../support/helpers.mjs";

//-- Switching a card to edit mode must not change its height (no layout jump). For every "Edit" button on a
//-- page: the card's content height before vs after clicking it.
const jumps: string[] = [];

async function measure(page: Page, label: string) {
    await page.waitForTimeout(900);
    const count = await page.getByRole("button", { name: "Edit", exact: true }).count();
    for (let i = 0; i < count; i++) {
        await page.reload();
        await page.waitForTimeout(700);
        if (label === "project settings") await page.getByRole("tab", { name: "Settings" }).click();
        const button = page.getByRole("button", { name: "Edit", exact: true }).nth(i);
        if (!(await button.isVisible().catch(() => false))) continue;
        const card = button.locator("xpath=ancestor::*[self::section or contains(@class,'card') or contains(@class,'panel')][1]");
        const handle = await card.elementHandle({ timeout: 3000 }).catch(() => null);
        if (!handle) continue;
        const span = () =>
            handle.evaluate((el) => {
                const kids = Array.from(el.children).filter((kid) => (kid as HTMLElement).offsetParent !== null);
                return kids.length ? kids[kids.length - 1].getBoundingClientRect().bottom - kids[0].getBoundingClientRect().top : 0;
            });
        const before = await span();
        const title = (await handle.innerText()).split("\n")[0];
        await button.click();
        await page.waitForTimeout(300);
        const after = await span();
        if (Math.abs(after - before) > 1) jumps.push(`${label} · ${title} · ${before.toFixed(0)} → ${after.toFixed(0)}`);

    }
}

test("cards keep their height in edit mode", async ({ page }) => {
    test.setTimeout(240_000);
    const email = `h-${Date.now()}@example.com`;
    await signInWithNewCompany(page, CONSOLE_URL, { email, company: "Height Co", domain: "yahoo.com" });
    await completeSetup(API_URL, email);
    await page.goto(`${CONSOLE_URL}/team/hire`);
    await page.fill("#nm", "Minh");
    await page.getByRole("button", { name: "Hire agent →" }).click();
    await page.waitForURL(/\/team\/[a-f0-9]{24}$/);
    await measure(page, "agent detail");
    await page.goto(`${CONSOLE_URL}/projects/new`);
    await page.fill("#pn", "Heights");
    await page.getByRole("button", { name: "Create project" }).click();
    await page.waitForURL(/\/projects\/[a-f0-9]{24}$/);
    await measure(page, "project overview");
    await page.getByRole("tab", { name: "Settings" }).click();
    await measure(page, "project settings");
    await page.goto(`${CONSOLE_URL}/company`);
    await measure(page, "company");
    for (const sec of ["email", "computers", "ai", "memory"]) {
        await page.goto(`${CONSOLE_URL}/company/settings?sec=${sec}`);
        await measure(page, `settings ${sec}`);
    }
    await routeGoogle(page);
    await page.goto(`${ADMIN_URL}/login`);
    await page.evaluate(() => localStorage.setItem("e2e.googleEmail", "root@tamidi.com"));
    await page.reload();
    await page.locator("[data-testid=google-button]").click();
    await page.waitForURL(`${ADMIN_URL}/`);
    for (const tab of ["limits", "pricing", "billing"]) {
        await page.goto(`${ADMIN_URL}/settings?tab=${tab}`);
        await measure(page, `admin settings ${tab}`);
    }
    await page.goto(`${ADMIN_URL}/tenants`);
    await page.locator("tbody tr a").first().click();
    await measure(page, "admin tenant");
    await page.goto(`${ADMIN_URL}/skills/backend`);
    await measure(page, "admin skill");
    await page.goto(`${ADMIN_URL}/skills?tab=defaults`);
    await measure(page, "admin role defaults");
    expect(jumps).toEqual([]);
});
