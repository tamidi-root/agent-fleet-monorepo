import { expect, test, type Page } from "@playwright/test";
import { MongoClient, ObjectId } from "mongodb";

import { ADMIN_URL, API_URL, CONSOLE_URL, E2E_DB } from "../playwright.config";
import { consoleApi, routeGoogle, signInWithNewCompany } from "../support/helpers.mjs";

//-- Admin, Payments: mana packs and bill payments in one list; a transfer the payment service didn't match is accepted
//-- by hand and credited like a matched one.
const owner = `payments-${Date.now()}@example.com`;
const company = `Pay Co ${Date.now()}`;
const paymentRef = `MANA${Date.now()}`;
const paidRef = `MANAPAID${Date.now()}`;

const db = async <T,>(run: (client: MongoClient) => Promise<T>) => {
    const client = await MongoClient.connect(E2E_DB);
    try {
        return await run(client);
    } finally {
        await client.close();
    }
};

const signInAdmin = async (page: Page) => {
    await routeGoogle(page);
    await page.goto(`${ADMIN_URL}/login`);
    await page.evaluate(() => localStorage.setItem("e2e.googleEmail", "root@tamidi.com"));
    await page.reload();
    await page.locator("[data-testid=google-button]").click();
    await expect(page).toHaveURL(`${ADMIN_URL}/`);
};

test("a pending mana purchase is accepted by hand and its mana credited", async ({ page }) => {
    await signInWithNewCompany(page, CONSOLE_URL, { email: owner, company });
    const { headers } = await consoleApi(API_URL, owner);
    const tenantId = headers["x-tenant-id"];
    await db(async (client) => {
        const user = await client.db().collection("user").findOne({ email: owner });
        const now = Date.now();
        await client.db().collection("manapurchase").insertOne({
            tenantId: new ObjectId(tenantId),
            usd: 10,
            mana: 1000,
            amountQuote: 250000,
            vatRate: 8,
            vatQuote: 20000,
            totalQuote: 270000,
            currency: "VND",
            paymentRef,
            status: "PENDING",
            expiresAt: now + 86_400_000,
            userId: String(user!._id),
            createdAt: now,
            lastModified: now,
        });
        //-- one already paid: kept out of the Pending view
        await client.db().collection("manapurchase").insertOne({
            tenantId: new ObjectId(tenantId),
            usd: 10, mana: 1000, amountQuote: 250000, vatRate: 8, vatQuote: 20000, totalQuote: 270000, currency: "VND",
            paymentRef: paidRef,
            status: "PAID",
            expiresAt: now,
            paidAt: now - 1000,
            createdAt: now - 2000,
            lastModified: now,
        });
    });

    await signInAdmin(page);
    await page.locator(".af-nav").getByRole("link", { name: "Payments" }).click();
    await expect(page).toHaveURL(`${ADMIN_URL}/payments`);
    await expect(page.locator("tbody tr", { hasText: paidRef })).toBeVisible();
    await page.getByRole("button", { name: "Pending", exact: true }).click();
    await expect(page).toHaveURL(`${ADMIN_URL}/payments?status=PENDING`);

    await expect(page.locator("tbody tr", { hasText: paidRef })).toHaveCount(0);
    const row = page.locator("tbody tr", { hasText: paymentRef });
    await expect(row).toContainText("AI credits");
    await expect(row).toContainText("1,000 AI credits");
    await expect(row).toContainText(company);
    await expect(row).toContainText(owner);
    await expect(row).toContainText("270,000 ₫");
    await expect(row).toContainText("Pending");

    await row.getByRole("button", { name: "Accept" }).click();
    const dialog = page.getByRole("dialog");
    await expect(dialog).toContainText(`Accept 270,000 ₫ from ${company}?`);
    await expect(dialog).toContainText(paymentRef);
    await dialog.getByRole("button", { name: "Accept" }).click();
    await expect(page.getByText("Payment accepted").first()).toBeVisible();
    await expect(row).toHaveCount(0);

    await page.getByRole("button", { name: "Paid", exact: true }).click();
    const paid = page.locator("tbody tr", { hasText: paymentRef });
    await expect(paid).toContainText("Paid");
    await expect(paid).toContainText("Accepted by root@tamidi.com");
    await expect(paid.getByRole("button", { name: "Accept" })).toHaveCount(0);

    const stored = await db(async (client) => ({
        purchase: await client.db().collection("manapurchase").findOne({ paymentRef }),
        tenant: await client.db().collection("tenant").findOne({ _id: new ObjectId(tenantId) }),
    }));
    expect(stored.purchase?.status).toBe("PAID");
    expect(stored.purchase?.acceptedBy).toBe("root@tamidi.com");
    expect(stored.tenant?.manaBought).toBe(2000);
});
