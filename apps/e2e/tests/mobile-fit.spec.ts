//-- The console at an iPhone's width (390x844) against mocked API answers (lib/mock-console.ts): needs the console
//-- running (E2E_CONSOLE_URL) and nothing else. Screenshots go to E2E_SHOT_DIR, named with E2E_SHOT_LABEL.
import path from "node:path";
import { expect, type Locator, type Page, test } from "@playwright/test";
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

//-- the chat opens and seals messages with the key, so this device holds a real one (made by the console's own code), and
//-- the one agent on the chat has a key this company key endorsed: that is what turns the composer on
const keepRealCompanyKey = async (page: Page) => {
    await page.goto("/terms");
    const common = (file: string) => `/@fs${path.resolve(process.cwd(), "../../shared/common/src/crypto", file)}`;
    return page.evaluate(
        async ({ tenantId, tenantKeyModule, keyIdsModule }) => {
            const { createTenantKeys } = await import(/* @vite-ignore */ tenantKeyModule);
            const { agentKeyClaim, endorseAgentKey } = await import(/* @vite-ignore */ keyIdsModule);
            const { keepKeys } = await import(/* @vite-ignore */ "/src/helpers/keys.ts");
            const { keys } = await createTenantKeys();
            await keepKeys(tenantId, keys);
            const b64 = (bytes: ArrayBuffer) => btoa(String.fromCharCode(...new Uint8Array(bytes))).replaceAll("+", "-").replaceAll("/", "_").replaceAll("=", "");
            const encryption = (await crypto.subtle.generateKey({ name: "X25519" }, true, ["deriveBits"])) as CryptoKeyPair;
            const signing = (await crypto.subtle.generateKey({ name: "Ed25519" }, true, ["sign", "verify"])) as CryptoKeyPair;
            const key = {
                agentId: "a1",
                agentName: "Leah",
                computerId: "c1",
                computerName: "computer",
                encryptionPublicKey: b64(await crypto.subtle.exportKey("raw", encryption.publicKey)),
                signingPublicKey: b64(await crypto.subtle.exportKey("raw", signing.publicKey)),
            };
            const claim = await agentKeyClaim(keys.id, key);
            return { fingerprint: keys.id as string, agentKey: { ...key, id: "k1", keyId: claim.keyId, status: "ACTIVE", endorsement: await endorseAgentKey(keys.signing.privateKey, claim), createdAt: Date.now() } };
        },
        { tenantId: TENANT_ID, tenantKeyModule: common("tenant-key.ts"), keyIdsModule: common("key-ids.ts") },
    );
};

const rectOf = async (locator: Locator) => (await locator.boundingBox())!;

test("Unlock with passkey and Unlock fill the card, the Recovery code input is as tall as the button", async ({ page }) => {
    await mockConsole(page, { passkey: true });
    await page.goto("/company");
    const input = page.getByLabel("Recovery code");
    await expect(input).toBeVisible();
    const passkey = page.getByRole("button", { name: "Unlock with passkey" });
    const unlock = page.getByRole("button", { name: "Unlock", exact: true });
    const card = page.getByRole("region").filter({ has: input });
    await expect(passkey).toBeVisible();
    await shot(page, "unlock-passkey");

    const [cardBox, passkeyBox, unlockBox, inputBox] = await Promise.all([rectOf(card), rectOf(passkey), rectOf(unlock), rectOf(input)]);
    const padding = await card.evaluate((element) => {
        const style = getComputedStyle(element);
        return parseFloat(style.paddingLeft) + parseFloat(style.paddingRight) + parseFloat(style.borderLeftWidth) + parseFloat(style.borderRightWidth);
    });
    const inner = cardBox.width - padding;
    expect(unlockBox.width, "Unlock fills the card").toBeGreaterThanOrEqual(inner - 1);
    expect(passkeyBox.width, "Unlock with passkey fills the card like Unlock").toBeGreaterThanOrEqual(inner - 1);
    expect(inputBox.width, "the input fills the card").toBeGreaterThanOrEqual(inner - 1);
    expect(passkeyBox.x).toBeCloseTo(unlockBox.x, 0);

    expect(inputBox.height, "the Recovery code input is as tall as the Unlock button").toBeCloseTo(unlockBox.height, 0);
    expect(inputBox.height, "a normal field height").toBeGreaterThanOrEqual(40);
    const text = await input.evaluate((element) => {
        const style = getComputedStyle(element);
        return { top: parseFloat(style.paddingTop), bottom: parseFloat(style.paddingBottom), size: parseFloat(style.fontSize) };
    });
    expect(text.top, "text is centered vertically").toBeCloseTo(text.bottom, 0);
    expect(text.size, "16px or more, or iOS Safari zooms in on focus").toBeGreaterThanOrEqual(16);
    await expectNoSidewaysScroll(page, "Unlock with a passkey");
});

//-- iOS Safari keeps the layout viewport (innerHeight, 100vh, 100dvh) when the keyboard opens and shrinks only the visual
//-- viewport: this stands in for it, as the browsers here have no on-screen keyboard
const fakeVisualViewport = (page: Page) =>
    page.addInitScript(() => {
        const target = new EventTarget();
        const fake = Object.assign(target, { width: window.innerWidth, height: window.innerHeight, offsetTop: 0, offsetLeft: 0, scale: 1 });
        Object.defineProperty(window, "visualViewport", { value: fake, configurable: true });
        (window as unknown as { setVisualViewport: (height: number, offsetTop: number) => void }).setVisualViewport = (height, offsetTop) => {
            fake.height = height;
            fake.offsetTop = offsetTop;
            target.dispatchEvent(new Event("resize"));
        };
    });

const KEYBOARD = 336;
const openViewport = (page: Page, height: number, offsetTop = 0) =>
    page.evaluate(([h, top]) => (window as unknown as { setVisualViewport: (height: number, offsetTop: number) => void }).setVisualViewport(h, top), [height, offsetTop]);

test("Team chat: with the keyboard open the composer sits above it and the page does not scroll", async ({ page }) => {
    const height = page.viewportSize()!.height;
    await fakeVisualViewport(page);
    await mockConsole(page);
    const { fingerprint, agentKey } = await keepRealCompanyKey(page);
    await mockConsole(page, { project: { id: "p1", name: "Website", members: [{ id: "a1", name: "Leah", role: "PROJECT_MANAGER", status: "ACTIVE" }], keys: [agentKey] }, keyFingerprint: fingerprint });
    await page.goto("/focus/p1");
    const composer = page.getByRole("combobox", { name: /Message the team/ });
    await expect(composer).toBeEnabled();
    const log = page.locator(".team-chat-log");
    await expect(log).toBeVisible();
    await shot(page, "chat-closed");

    const bottomGap = async (visibleHeight: number, offsetTop = 0) => offsetTop + visibleHeight - (await rectOf(composer)).y - (await rectOf(composer)).height;
    expect(await bottomGap(height), "keyboard closed: composer within a few px of the screen bottom").toBeLessThan(32);

    await composer.focus();
    await openViewport(page, height - KEYBOARD);
    await page.waitForTimeout(150);
    await shot(page, "chat-keyboard");
    const open = await page.evaluate(() => ({ scrollHeight: document.documentElement.scrollHeight, scrollY: window.scrollY, bodyScroll: document.body.scrollHeight }));
    expect(open.scrollHeight, "the page has no more height than the screen: nothing to scroll past").toBeLessThanOrEqual(height);
    expect(open.scrollY).toBe(0);
    const gap = await bottomGap(height - KEYBOARD);
    expect(gap, "composer is above the keyboard").toBeGreaterThanOrEqual(0);
    expect(gap, "and directly above it: no big empty space").toBeLessThan(24);
    const logBox = await rectOf(log);
    expect(logBox.height, "the message list stays visible").toBeGreaterThan(120);
    expect(logBox.y + logBox.height, "the message list ends above the composer").toBeLessThanOrEqual((await rectOf(composer)).y + 1);
    expect((await rectOf(page.locator(".af-aside"))).y, "the top bar stays on screen").toBeGreaterThanOrEqual(0);

    //-- Safari scrolls the visual viewport to the field: the chat follows it
    await openViewport(page, height - KEYBOARD, 120);
    await page.waitForTimeout(150);
    const followed = await bottomGap(height - KEYBOARD, 120);
    expect(followed).toBeGreaterThanOrEqual(0);
    expect(followed).toBeLessThan(24);

    await openViewport(page, height);
    await page.waitForTimeout(150);
    await shot(page, "chat-keyboard-closed-again");
    expect(await bottomGap(height), "keyboard closed again").toBeLessThan(32);
});

const AGENT = { id: "a1", name: "Leah", role: "PROJECT_MANAGER", status: "AVAILABLE", skills: [], channels: [], projects: [], budgetCents: 2000, spendCents: 0, inboxCount: 0, deletable: true, createdAt: Date.now() };

const openAgentChat = async (page: Page) => {
    await mockConsole(page);
    const { fingerprint, agentKey } = await keepRealCompanyKey(page);
    await mockConsole(page, { keyFingerprint: fingerprint, agents: { a1: AGENT }, agentChat: { id: "a1", keys: [agentKey] } });
    await page.goto("/team/a1?tab=chat");
    const composer = page.getByRole("complementary", { name: /Leah/ }).getByRole("textbox");
    await expect(composer).toBeEnabled();
    return composer;
};

test("Chat with an agent: Enter is a new line, only Send sends, and the composer is the team chat's compact row", async ({ page }) => {
    const composer = await openAgentChat(page);
    const panel = page.getByRole("complementary", { name: /Leah/ });
    const posts: string[] = [];
    page.on("request", (request) => request.method() === "POST" && new URL(request.url()).pathname === "/agent/a1/chat" && posts.push(request.url()));
    await shot(page, "agent-chat-empty");

    await composer.fill("first line");
    await composer.press("Enter");
    await composer.pressSequentially("second line");
    await page.waitForTimeout(300);
    await shot(page, "agent-chat-typed");
    expect(await composer.inputValue(), "Enter adds a line").toBe("first line\nsecond line");
    expect(posts, "Enter does not send").toEqual([]);
    expect((await rectOf(composer)).height, "the box grew to two lines").toBeGreaterThan(44);
    await shot(page, "agent-chat-two-lines");

    const [attach, send] = [panel.getByRole("button", { name: /^Attach files/ }), panel.getByRole("button", { name: "Send", exact: true })];
    const [attachBox, sendBox, composerBox] = await Promise.all([rectOf(attach), rectOf(send), rectOf(composer)]);
    expect(attachBox.width, "round attach button, as in the team chat").toBe(36);
    expect(sendBox.width, "round send button, as in the team chat").toBe(36);
    expect(attachBox.x + attachBox.width, "attach, the message and send are in one row").toBeLessThanOrEqual(composerBox.x);
    expect(composerBox.x + composerBox.width).toBeLessThanOrEqual(sendBox.x);
    expect(sendBox.y + sendBox.height, "send sits on the bottom line of the box").toBeCloseTo(composerBox.y + composerBox.height, -1);
    expect((await composer.evaluate((element) => parseFloat(getComputedStyle(element).fontSize))), "16px or more, or iOS Safari zooms in on focus").toBeGreaterThanOrEqual(16);
    await expectNoSidewaysScroll(page, "chat with an agent");

    await send.click();
    await expect.poll(() => posts.length, "Send sends").toBe(1);
});

//-- iOS Safari zooms in on a field under 16px when it gets focus, so no field on a phone may be smaller
const FIELD_SCREENS = ["/company/settings", "/connectors", "/projects/new", "/knowledge", "/team/hire?role=ENGINEER", "/activities", "/billing"];

test("Every input, textarea and select on phone screens has a font size of 16px or more", async ({ page }) => {
    await mockConsole(page);
    await keepCompanyKey(page);
    const small: string[] = [];
    let fields = 0;
    const check = async (where: string) => {
        const sizes = await page.evaluate(() =>
            [...document.querySelectorAll<HTMLElement>("input, textarea, select")]
                .filter((element) => (element as HTMLInputElement).type !== "hidden" && element.getClientRects().length > 0)
                .map((element) => ({ field: `${element.tagName.toLowerCase()}${(element as HTMLInputElement).type ? `[${(element as HTMLInputElement).type}]` : ""}${element.getAttribute("aria-label") ? ` "${element.getAttribute("aria-label")}"` : ""}`, size: parseFloat(getComputedStyle(element).fontSize) })),
        );
        fields += sizes.length;
        for (const { field, size } of sizes) if (size < 16) small.push(`${where}: ${field} ${size}px`);
    };
    for (const route of FIELD_SCREENS) {
        await page.goto(route);
        await page.waitForLoadState("networkidle");
        await check(route);
    }
    expect(fields, "the screens do have fields").toBeGreaterThan(4);
    expect(small, "fields under 16px").toEqual([]);
});

test("The Recovery code and chat composer fields have a font size of 16px or more", async ({ page }) => {
    await mockConsole(page);
    await page.goto("/company");
    await check16(page.getByLabel("Recovery code"));
    await page.getByLabel("Recovery code").focus();
    await shot(page, "unlock-recovery-focus");
    const composer = await openAgentChat(page);
    await check16(composer);
});

const check16 = async (field: Locator) => {
    await expect(field).toBeVisible();
    expect(await field.evaluate((element) => parseFloat(getComputedStyle(element).fontSize))).toBeGreaterThanOrEqual(16);
};
