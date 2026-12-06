import { expect, test, type Page } from "@playwright/test";
import { buildSignatureHeader } from "tamidi-payment-sdk/backend";

import { ADMIN_URL, API_URL, PAYMENT_WEBHOOK_SECRET } from "../playwright.config";
import { googleIdToken, routeGoogle } from "../support/helpers.mjs";

//-- System settings, Billing tab: the payout account (SePay through the payment service) and the e-invoice provider
//-- account, against the fake payment service and VIN-CA in support/fake-payment.mjs.

const signInAdmin = async (page: Page) => {
    await routeGoogle(page);
    await page.goto(`${ADMIN_URL}/login`);
    await page.evaluate(() => localStorage.setItem("e2e.googleEmail", "root@tamidi.com"));
    await page.reload();
    await page.locator("[data-testid=google-button]").click();
    await expect(page).toHaveURL(`${ADMIN_URL}/`);
    await page.goto(`${ADMIN_URL}/settings?tab=billing`);
};

const group = (page: Page, title: string) => page.getByRole("tabpanel").locator(".grp", { has: page.getByText(title, { exact: true }) });
const row = (page: Page, title: string, label: string) => group(page, title).locator(".kv", { hasText: label });
const toast = (page: Page, text: string | RegExp) => page.getByText(text).first();

test.describe.serial("billing setup", () => {
    test("invoicing: VAT rate takes decimals, up to 100", async ({ page }) => {
        await signInAdmin(page);
        const invoicing = group(page, "// Invoicing");
        await expect(row(page, "// Invoicing", "VAT rate")).toContainText("8%");
        await invoicing.getByRole("button", { name: "Edit" }).click();
        await invoicing.locator("#b6").fill("120");
        await invoicing.getByRole("button", { name: "Save" }).click();
        await expect(toast(page, "VAT rate: the value isn't valid.")).toBeVisible();
        await invoicing.locator("#b6").fill("8.5");
        await invoicing.getByRole("button", { name: "Save" }).click();
        await expect(row(page, "// Invoicing", "VAT rate")).toContainText("8.5%");
    });

    test("payout account: link through SePay's page, then unlink", async ({ page }) => {
        await signInAdmin(page);
        const payout = group(page, "// Payout account");
        await expect(row(page, "// Payout account", "status")).toContainText("Not linked");

        await payout.getByRole("button", { name: "Link account" }).click();
        const dialog = page.getByRole("dialog");
        await dialog.getByLabel("account number").fill("1234567890");
        await dialog.getByRole("button", { name: "Check" }).click();
        await expect(dialog).toContainText("Not linked yet. Continue to SePay to link it.");
        await dialog.getByRole("button", { name: "Continue to SePay →" }).click();

        //-- fake SePay page → API callback → back on the Billing tab, query cleaned up
        await expect(page).toHaveURL(`${ADMIN_URL}/settings?tab=billing`);
        await expect(toast(page, "Bank account linked.")).toBeVisible();
        await expect(row(page, "// Payout account", "status")).toContainText("Linked");
        await expect(row(page, "// Payout account", "bank")).toContainText("MB Bank");
        await expect(row(page, "// Payout account", "account number")).toContainText("1234567890");
        await expect(row(page, "// Payout account", "account holder")).toContainText("TAMIDI JSC");

        //-- one linked account at a time
        await expect(payout.getByRole("button", { name: "Link account" })).toHaveCount(0);
        await payout.getByRole("button", { name: "Unlink" }).click();
        await page.getByRole("dialog").getByRole("button", { name: "Continue to SePay →" }).click();
        await expect(toast(page, "Bank account unlinked.")).toBeVisible();
        await expect(row(page, "// Payout account", "status")).toContainText("Not linked");
        await expect(row(page, "// Payout account", "bank")).toContainText("—");
    });

    test("payout account: reuse a link the payment service already holds", async ({ page }) => {
        await signInAdmin(page);
        await group(page, "// Payout account").getByRole("button", { name: "Link account" }).click();
        const dialog = page.getByRole("dialog");
        await dialog.getByLabel("account number").fill("9999 000 111");
        await dialog.getByRole("button", { name: "Check" }).click();
        await expect(dialog).toContainText("MB Bank · 9999000111");
        await expect(dialog).toContainText("TAMIDI JSC · myshop");
        await dialog.getByRole("button", { name: "Use this account" }).click();

        await expect(dialog).toHaveCount(0);
        await expect(row(page, "// Payout account", "status")).toContainText("Linked");
        await expect(row(page, "// Payout account", "account number")).toContainText("9999000111");
    });

    test("payment webhook: signed events apply once, unsigned ones are refused", async ({ page, request }) => {
        const session = await request.post(`${API_URL}/admin/session`, { data: { idToken: await googleIdToken("root@tamidi.com") } });
        const token = (await session.json()).accessToken.token;
        const setup = await (await request.get(`${API_URL}/admin/billing/setup`, { headers: { authorization: token } })).json();
        const bankAccountId = setup.payoutAccount.paymentBankAccountId;
        expect(bankAccountId).toBeTruthy();

        const raw = JSON.stringify({ type: "bank_account.unlinked", data: { bankAccountId } });
        const send = (signature: string) =>
            request.post(`${API_URL}/callback/payment`, {
                headers: { "content-type": "application/json", "x-payment-signature": signature, "x-payment-event-id": `evt-${bankAccountId}` },
                data: raw,
            });

        expect((await send(buildSignatureHeader("whsec_wrong", Math.floor(Date.now() / 1000), raw))).status()).toBe(401);
        const signed = buildSignatureHeader(PAYMENT_WEBHOOK_SECRET, Math.floor(Date.now() / 1000), raw);
        const first = await send(signed);
        expect(first.status()).toBe(200);
        expect(await first.json()).toEqual({ success: true });
        //-- redelivered: acknowledged, not applied again
        expect(await (await send(signed)).json()).toEqual({ success: true, duplicate: true });

        await signInAdmin(page);
        await expect(row(page, "// Payout account", "status")).toContainText("Not linked");
    });

    test("e-invoice: login checked with the provider, a VAT series required, password kept, then disabled", async ({ page }) => {
        await signInAdmin(page);
        const einvoice = group(page, "// E-invoice");
        await expect(row(page, "// E-invoice", "status")).toContainText("not set up");
        //-- MISA needs our integrator credential, which this server doesn't have
        await einvoice.getByRole("button", { name: "Edit" }).click();
        await expect(einvoice.locator("#ei-provider option", { hasText: "MISA" })).toBeDisabled();

        await einvoice.locator("#ei-tax").fill("0101234567");
        await einvoice.locator("#ei-user").fill("demo");
        await einvoice.locator("#ei-pass").fill("wrong");
        await einvoice.getByRole("button", { name: "Load" }).click();
        await expect(toast(page, "Sai tên đăng nhập hoặc mật khẩu")).toBeVisible();

        await einvoice.locator("#ei-pass").fill("secret");
        await einvoice.getByRole("button", { name: "Load" }).click();
        await expect(einvoice.locator("#ei-template option")).toHaveCount(3);
        //-- a ticket series is not an invoice
        await einvoice.locator("#ei-template").selectOption({ label: "C26TVE · 5 — Vé" });
        await einvoice.getByRole("button", { name: "Save" }).click();
        await expect(toast(page, "Series C26TVE is not an invoice series")).toBeVisible();

        await einvoice.locator("#ei-template").selectOption({ label: "C26TAA · 1 — Hóa đơn GTGT" });
        await einvoice.locator("#ei-mode").selectOption("draft");
        await einvoice.getByRole("button", { name: "Save" }).click();
        await expect(einvoice.getByRole("button", { name: "Edit" })).toBeVisible();
        await expect(row(page, "// E-invoice", "provider")).toContainText("VIN-CA");
        await expect(row(page, "// E-invoice", "template")).toContainText("C26TAA · 1");
        await expect(row(page, "// E-invoice", "password")).toContainText("••••••••");
        await expect(row(page, "// E-invoice", "issuing")).toContainText("Draft, sign in the portal");
        await expect(row(page, "// E-invoice", "status")).toContainText("Active");

        //-- a blank password keeps the stored one
        await einvoice.getByRole("button", { name: "Edit" }).click();
        await expect(einvoice.locator("#ei-pass")).toHaveAttribute("placeholder", "unchanged");
        await einvoice.locator("#ei-mode").selectOption("auto");
        await einvoice.getByRole("button", { name: "Save" }).click();
        await expect(row(page, "// E-invoice", "issuing")).toContainText("Publish automatically");

        await einvoice.getByRole("button", { name: "Disable" }).click();
        await page.getByRole("dialog").getByRole("button", { name: "Disable" }).click();
        await expect(row(page, "// E-invoice", "status")).toContainText("Disabled");
    });
});
