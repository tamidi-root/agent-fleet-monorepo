//-- A connector whose sign-in was lost (Lisa's Google Chat refresh was refused at night, and nobody saw it): the side
//-- menu's Connectors item shows how many, and the list shows it beside the name, at a desktop's and a phone's width.
//-- Against mocked API answers (lib/mock-console.ts): needs the console running (E2E_CONSOLE_URL) and nothing else.
import path from "node:path";
import { expect, type Page, test } from "@playwright/test";
import { mockConsole, TENANT_ID } from "../lib/mock-console";

const SHOT_DIR = process.env.E2E_SHOT_DIR || "test-results";

const connector = (id: string, name: string, kind: string, signInState: string, extra: Record<string, unknown> = {}) => ({
    id, ref: `ref-${id}`, name, kind, catalogId: kind.toLowerCase(), auth: "SHARED", status: "ACTIVE", secretaryAccess: "NONE", pmAccess: "READ", engineerAccess: "READ",
    hasSecret: signInState === "SIGNED_IN", signInState, projectIds: ["p1"], allowed: 1, connected: 1, createdAt: 1, ...extra,
});

const CONNECTORS = [
    connector("c1", "tamidi Azure Devops", "AZURE_DEVOPS", "SIGNED_IN"),
    connector("c2", "thong.dang@coderpush.com", "IMAP", "SIGNED_IN"),
    connector("c3", "thong.dang@coderpush.com", "GOOGLE_CHAT_READ", "NEEDS_SIGN_IN"),
    connector("c4", "moneta Plane", "PLANE", "NOT_SIGNED_IN"),
];

const keepCompanyKey = async (page: Page) => {
    await page.goto("/terms");
    await page.evaluate(
        (tenantId) =>
            new Promise<void>((resolve, reject) => {
                const open = indexedDB.open("agent-fleet-keys", 1);
                open.onupgradeneeded = () => open.result.createObjectStore("tenant-keys");
                open.onerror = () => reject(open.error);
                open.onsuccess = () => {
                    const tx = open.result.transaction("tenant-keys", "readwrite");
                    tx.objectStore("tenant-keys").put({ id: "f".repeat(64) }, tenantId);
                    tx.oncomplete = () => {
                        open.result.close();
                        resolve();
                    };
                };
            }),
        TENANT_ID,
    );
};

for (const width of [1400, 390]) {
    test(`a lost sign-in shows on the menu and in the list at ${width}px`, async ({ page }) => {
        await page.setViewportSize({ width, height: 900 });
        await mockConsole(page, { connectors: CONNECTORS, connectorsNeedSignIn: 1 });
        await keepCompanyKey(page);
        await page.goto("/connectors");
        const rows = page.getByTestId("connector-row");
        await expect(rows).toHaveCount(4);
        //-- beside the name: only the Google Chat one, whose sign-in was lost
        await expect(page.getByTestId("needs-sign-in")).toHaveCount(1);
        await expect(rows.nth(2).getByTestId("needs-sign-in")).toBeVisible();
        //-- the state column shows Google Chat's sign-in too (an inbox has none)
        await expect(rows.nth(2).locator("td").nth(3)).toHaveText(/needs sign-in/i);
        await expect(rows.nth(1).locator("td").nth(3)).toHaveText("—");
        if (width < 600) await page.getByRole("button", { name: /menu/i }).first().click();
        //-- the side menu's Connectors item counts it
        const item = page.getByRole("navigation").getByText("Connectors", { exact: true }).locator("xpath=..");
        await expect(item.locator(".af-count")).toHaveText("1");
        await page.screenshot({ path: path.join(SHOT_DIR, `connector-sign-in-badge-${width}.png`), fullPage: true });
    });
}
