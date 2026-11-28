import { expect, test } from "@playwright/test";

import { ADMIN_URL, API_URL, CONSOLE_URL } from "../playwright.config";
import { googleIdToken, routeGoogle, signInConsole } from "../support/helpers.mjs";

const run = Date.now();
const owner = `owner-${run}@example.com`;

test.describe.serial("console sign-in", () => {
    test("home page leads to sign-in", async ({ page }) => {
        await page.goto(CONSOLE_URL);
        await expect(page.getByRole("heading", { name: "Hire a software team that remembers." })).toBeVisible();
        await page.getByRole("link", { name: "Sign in" }).click();
        await expect(page).toHaveURL(`${CONSOLE_URL}/login`);
        await expect(page.getByRole("heading", { name: "Sign in to Agent Fleet" })).toBeVisible();
    });

    test("a new owner signs in with Google and sets up the company", async ({ page }) => {
        await signInConsole(page, CONSOLE_URL, owner);
        await expect(page).toHaveURL(`${CONSOLE_URL}/welcome`);
        await expect(page.getByText(owner)).toBeVisible();

        await page.fill("#tn", "Your Company");

        //-- the domain is checked against real DNS before it can be used
        await page.getByRole("button", { name: "Check DNS" }).click();
        await expect(page.getByText("Enter a domain like agents.yourcompany.com")).toBeVisible();
        await page.fill("#dm", "no-mx-here.invalid");
        await page.getByRole("button", { name: "Check DNS" }).click();
        await expect(page.getByText("No MX records for no-mx-here.invalid")).toBeVisible();
        await expect(page.getByRole("button", { name: "Continue →" })).toHaveAttribute("aria-disabled", "true");

        await page.fill("#dm", "tamidi.com");
        await page.getByRole("button", { name: "Check DNS" }).click();
        await expect(page.getByText("tamidi.com resolves")).toBeVisible();
        await expect(page.getByText("Accept the terms to continue.")).toBeVisible();
        await page.locator("input.cb").check();
        await page.getByRole("button", { name: "Continue →" }).click();

        await expect(page).toHaveURL(`${CONSOLE_URL}/company`);
        await expect(page.getByRole("heading", { name: "Your Company" })).toBeVisible();
        const profile = page.locator("section", { has: page.getByRole("heading", { name: "// Profile" }) });
        await expect(profile).toContainText(/[a-f0-9]{24}/);
        await expect(profile).toContainText("tamidi.com");
        await expect(profile).toContainText(owner);
        await expect(page.getByRole("heading", { name: "// Setup · 1 of 4" })).toBeVisible();
    });

    test("the owner renames the company from the profile card", async ({ page }) => {
        await signInConsole(page, CONSOLE_URL, owner);
        //-- one company per person: sign-in goes straight to it
        await expect(page).toHaveURL(`${CONSOLE_URL}/company`);

        const profile = page.locator("section", { has: page.getByRole("heading", { name: "// Profile" }) });
        await profile.getByRole("button", { name: "Edit" }).click();
        await profile.locator("input").fill("Fleet Labs");
        await profile.getByRole("button", { name: "Save" }).click();
        await expect(page.getByRole("heading", { name: "Fleet Labs", level: 1 })).toBeVisible();

        await page.reload();
        await expect(page.getByRole("heading", { name: "Fleet Labs", level: 1 })).toBeVisible();
    });

    test("one company per person: onboarding leads back to it, and the API refuses a second", async ({ page, request }) => {
        await signInConsole(page, CONSOLE_URL, owner);
        await expect(page).toHaveURL(`${CONSOLE_URL}/company`);
        await page.goto(`${CONSOLE_URL}/welcome`);
        await expect(page).toHaveURL(`${CONSOLE_URL}/company`);

        const res = await request.post(`${API_URL}/session`, { data: { provider: "GOOGLE", data: [await googleIdToken(owner)] } });
        const token = (await res.json()).accessToken.token as string;
        const second = await request.post(`${API_URL}/tenant`, {
            headers: { authorization: token },
            data: { name: "Second Co", emailDomain: "gmail.com", acceptTerms: true },
        });
        expect(second.status()).toBe(422);
        expect((await second.json()).name).toBe("COMPANY_EXISTS");
    });

    test("signing out goes back to sign-in", async ({ page }) => {
        await signInConsole(page, CONSOLE_URL, owner);
        await expect(page).toHaveURL(`${CONSOLE_URL}/company`);
        await page.getByRole("button", { name: "Sign out" }).click();
        await expect(page).toHaveURL(`${CONSOLE_URL}/login`);
        await expect(page.getByRole("heading", { name: "Sign in to Agent Fleet" })).toBeVisible();

        //-- a signed-out visit to the console goes back to sign-in
        await page.goto(`${CONSOLE_URL}/company`);
        await expect(page).toHaveURL(`${CONSOLE_URL}/login`);
    });

    test("theme and language switch from the sidebar", async ({ page }) => {
        await signInConsole(page, CONSOLE_URL, owner);
        await expect(page).toHaveURL(`${CONSOLE_URL}/company`);

        await page.getByRole("button", { name: "Switch to light mode" }).click();
        await expect(page.locator("html")).toHaveAttribute("data-theme", "light");
        await page.getByRole("button", { name: "Language: English. Switch to Vietnamese" }).click();
        await expect(page.locator(".af-nav").getByRole("link", { name: "Dự án" })).toBeVisible();
        await expect(page.getByRole("button", { name: "Đăng xuất" })).toBeVisible();

        //-- back to the defaults for the other tests
        await page.getByRole("button", { name: "Ngôn ngữ: Tiếng Việt. Chuyển sang tiếng Anh" }).click();
        await page.getByRole("button", { name: "Switch to dark mode" }).click();
        await expect(page.locator("html")).toHaveAttribute("data-theme", "dark");
    });

    test("another user cannot open someone else's company", async ({ request }) => {
        const session = async (email: string) => {
            const res = await request.post(`${API_URL}/session`, { data: { provider: "GOOGLE", data: [await googleIdToken(email)] } });
            expect(res.ok()).toBeTruthy();
            return (await res.json()).accessToken.token as string;
        };

        const ownerToken = await session(owner);
        const me = await (await request.get(`${API_URL}/user/current`, { headers: { authorization: ownerToken } })).json();
        const tenantId = me.companies[0].id;

        const strangerToken = await session(`stranger-${run}@example.com`);
        const res = await request.get(`${API_URL}/tenant/current`, { headers: { authorization: strangerToken, "x-tenant-id": tenantId } });
        expect(res.status()).toBe(403);

        const ownRes = await request.get(`${API_URL}/tenant/current`, { headers: { authorization: ownerToken, "x-tenant-id": tenantId } });
        expect((await ownRes.json()).name).toBe("Fleet Labs");
    });
});

test.describe.serial("platform admin sign-in", () => {
    test("only the seeded ADMIN_EMAIL gets into the admin app", async ({ page }) => {
        await routeGoogle(page);
        await page.goto(ADMIN_URL);
        await expect(page).toHaveURL(`${ADMIN_URL}/login`);
        await expect(page.getByRole("heading", { name: "Sign in to the platform admin" })).toBeVisible();

        await page.evaluate((email) => localStorage.setItem("e2e.googleEmail", email), owner);
        await page.locator("[data-testid=google-button]").click();
        await expect(page.getByRole("heading", { name: "Not a platform admin" })).toBeVisible();
        await expect(page.getByText(`// Signed in as ${owner}`)).toBeVisible();

        await page.getByRole("button", { name: "← Use another account" }).click();
        await page.evaluate(() => localStorage.setItem("e2e.googleEmail", "root@tamidi.com"));
        await page.locator("[data-testid=google-button]").click();
        await expect(page).toHaveURL(`${ADMIN_URL}/`);
        //-- the sidebar shows navigation only: no email, no role line
        await expect(page.locator(".af-nav")).toBeVisible();
        await expect(page.getByText("root@tamidi.com")).toHaveCount(0);
        await expect(page.getByText("platform owner")).toHaveCount(0);

        await page.getByRole("button", { name: "Sign out" }).click();
        await expect(page).toHaveURL(`${ADMIN_URL}/login`);
    });

    test("console and admin sessions are not interchangeable", async ({ request }) => {
        const consoleRes = await request.post(`${API_URL}/session`, { data: { provider: "GOOGLE", data: [await googleIdToken("root@tamidi.com")] } });
        const consoleToken = (await consoleRes.json()).accessToken.token;
        const adminRes = await request.post(`${API_URL}/admin/session`, { data: { idToken: await googleIdToken("root@tamidi.com") } });
        const adminToken = (await adminRes.json()).accessToken.token;

        expect((await request.get(`${API_URL}/admin/session`, { headers: { authorization: consoleToken } })).status()).toBe(403);
        expect((await request.get(`${API_URL}/user/current`, { headers: { authorization: adminToken } })).status()).toBe(403);
        expect(await (await request.get(`${API_URL}/admin/session`, { headers: { authorization: adminToken } })).json()).toEqual({
            email: "root@tamidi.com",
        });
    });
});
