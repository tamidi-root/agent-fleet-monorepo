//-- The console at an iPhone's width (390x844) against mocked API answers (lib/mock-console.ts): needs the console
//-- running (E2E_CONSOLE_URL) and nothing else. Screenshots go to E2E_SHOT_DIR, named with E2E_SHOT_LABEL.
import path from "node:path";
import { expect, type Page, test } from "@playwright/test";
import { mockConsole, TENANT_ID } from "../lib/mock-console";

const WIDTH = 390;
const SHOT_DIR = process.env.E2E_SHOT_DIR || "test-results";
const LABEL = process.env.E2E_SHOT_LABEL || "after";

test.use({ viewport: { width: WIDTH, height: 844 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true });
test.describe.configure({ timeout: 90_000 });

const shot = (page: Page, name: string) => page.screenshot({ path: path.join(SHOT_DIR, `${name}-${WIDTH}-${LABEL}.png`) });

const scrollWidth = (page: Page) => page.evaluate(() => Math.max(document.documentElement.scrollWidth, document.body.scrollWidth));

//-- elements sticking out of the viewport's right edge, to name the culprit when the page scrolls sideways
const protruding = (page: Page) =>
    page.evaluate((width) => {
        const found: string[] = [];
        for (const element of document.body.querySelectorAll("*")) {
            const box = element.getBoundingClientRect();
            if (box.width > 0 && box.right > width + 0.5) found.push(`${element.tagName.toLowerCase()}${element.id ? `#${element.id}` : ""}.${String(element.className).trim().split(/\s+/).join(".")} right=${Math.round(box.right)}`);
        }
        return found.slice(0, 8);
    }, WIDTH);

const expectNoSidewaysScroll = async (page: Page, where: string) => {
    expect(await scrollWidth(page), `${where}: scrollWidth (sticking out: ${(await protruding(page)).join(" | ")})`).toBeLessThanOrEqual(WIDTH);
};

//-- this device already holds the company key (restoreKeys in helpers/keys.ts only compares the fingerprint)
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

test("Encryption key screen: Recovery code input and Unlock button sit inside the card", async ({ page }) => {
    await mockConsole(page);
    await page.goto("/company");
    const input = page.getByLabel("Recovery code");
    await expect(input).toBeVisible();
    const button = page.getByRole("button", { name: "Unlock", exact: true });
    const card = page.getByRole("region").filter({ has: input });
    await expect(button).toBeVisible();
    await shot(page, "unlock");

    const [cardBox, inputBox, buttonBox] = await Promise.all([card.boundingBox(), input.boundingBox(), button.boundingBox()]);
    for (const [name, box] of [["input", inputBox], ["button", buttonBox]] as const) {
        expect(box, `${name} is rendered`).toBeTruthy();
        expect(box!.x, `${name} starts inside the card`).toBeGreaterThanOrEqual(cardBox!.x);
        expect(box!.x + box!.width, `${name} ends inside the card`).toBeLessThanOrEqual(cardBox!.x + cardBox!.width);
    }
    expect(cardBox!.x + cardBox!.width, "the card is inside the screen").toBeLessThanOrEqual(WIDTH);
    await expectNoSidewaysScroll(page, "Encryption key");

    await input.fill("AAAA-BBBB-CCCC-DDDD-EEEE-FFFF-GGGG-HHHH");
    await shot(page, "unlock-filled");
    await expectNoSidewaysScroll(page, "Encryption key with a recovery code typed");
});

test("Key setup screen has no sideways scroll", async ({ page }) => {
    await mockConsole(page, { keyFingerprint: null });
    await page.goto("/welcome/key");
    await expect(page.getByRole("heading").first()).toBeVisible();
    await shot(page, "key-setup");
    await expectNoSidewaysScroll(page, "/welcome/key");
});

for (const route of ["/login", "/terms", "/privacy"]) {
    test(`${route} has no sideways scroll`, async ({ page }) => {
        await mockConsole(page);
        await page.goto(route);
        await expect(page.getByRole("heading").first()).toBeVisible();
        await shot(page, route.slice(1));
        await expectNoSidewaysScroll(page, route);
    });
}

const SCREENS = ["/company", "/company/settings", "/computers", "/connectors", "/projects", "/projects/new", "/knowledge", "/team", "/team/hire-secretary", "/team/hire", "/activities", "/billing", "/focus"];

test("Console screens have no sideways scroll", async ({ page }) => {
    await mockConsole(page);
    await keepCompanyKey(page);
    const sideways: string[] = [];
    for (const route of SCREENS) {
        await page.goto(route);
        await page.waitForLoadState("networkidle");
        await expect(page.locator("main, [role=main], .af-page").first(), route).toBeVisible();
        await shot(page, `screen${route.replaceAll("/", "-")}`);
        const width = await scrollWidth(page);
        if (width > WIDTH) sideways.push(`${route}: ${width}px (${(await protruding(page)).join(" | ")})`);
    }
    expect(sideways, "screens that scroll sideways").toEqual([]);
});
