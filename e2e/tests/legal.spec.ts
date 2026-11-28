import { expect, test } from "@playwright/test";

import { CONSOLE_URL } from "../playwright.config";
import { signInConsole } from "../support/helpers.mjs";

test.describe("terms and privacy", () => {
    test("the sign-in footer links to both pages", async ({ page }) => {
        await page.goto(`${CONSOLE_URL}/login`);
        await page.getByRole("link", { name: "Terms", exact: true }).click();
        await expect(page).toHaveURL(`${CONSOLE_URL}/terms`);
        await expect(page.getByRole("heading", { name: "Terms of Service", level: 1 })).toBeVisible();
        await expect(page.getByText("Tamidi Company Limited (Công ty TNHH Tamidi)").first()).toBeVisible();
        await expect(page.getByRole("heading", { name: /Governing law/ })).toBeVisible();

        await page.locator(".links").getByRole("link", { name: "Privacy" }).click();
        await expect(page).toHaveURL(`${CONSOLE_URL}/privacy`);
        await expect(page.getByRole("heading", { name: "Privacy Policy", level: 1 })).toBeVisible();
        await expect(page.getByText("Decree 13/2023/ND-CP", { exact: false })).toBeVisible();

        await page.getByRole("button", { name: "Tiếng Việt" }).click();
        await expect(page.getByRole("heading", { name: "Chính sách quyền riêng tư", level: 1 })).toBeVisible();
        await page.getByRole("button", { name: "English" }).click();
    });

    test("the onboarding consent opens the pages in a new tab", async ({ page, context }) => {
        await signInConsole(page, CONSOLE_URL, `legal-${Date.now()}@example.com`);
        await expect(page).toHaveURL(`${CONSOLE_URL}/welcome`);

        for (const [name, path, heading] of [
            ["Terms of Service", "/terms", "Terms of Service"],
            ["Privacy Policy", "/privacy", "Privacy Policy"],
        ]) {
            const [tab] = await Promise.all([context.waitForEvent("page"), page.getByRole("link", { name }).click()]);
            await expect(tab).toHaveURL(`${CONSOLE_URL}${path}`);
            await expect(tab.getByRole("heading", { name: heading, level: 1 })).toBeVisible();
            await tab.close();
        }

        //-- the form is still there
        await expect(page.getByRole("heading", { name: "Tell us about your company" })).toBeVisible();
    });
});
