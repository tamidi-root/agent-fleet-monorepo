//-- Focus Mode in the console (design/focus-mode-plan.md): locked in Setup Mode until the company has a secretary, a PM
//-- on a project, all of them on a computer, AI providers and memory; then the side panel lists the projects and each
//-- opens its team chat, where @ mentions a teammate.
//--
//-- No agent runs here: what fleet-host would do (an agent on a computer, its key, what it writes) is put in the local
//-- database, the keys and messages made in the page with the company key, as the console and the runtime make them.
//-- Needs the local backend (apps/backend, its .env) and the console. Screenshots go to E2E_SHOTS (default ./shots).
//-- Uses the harness on main (apps/e2e/lib, playwright.config.ts).
import { expect, test, type Page } from "@playwright/test";
import { database, newOwner } from "../lib/local.mjs";

const SHOTS = process.env.E2E_SHOTS || "shots";
const shot = (page: Page, name: string) => page.screenshot({ path: `${SHOTS}/${name}.png` });

const lastFromMe = async (projectId: string) => {
    const { client, db } = await database();
    try {
        return await db.collection("relaymessage").find({ threadKey: `team:${projectId}`, fromUserId: { $exists: true } }).sort({ _id: -1 }).limit(1).next();
    } finally {
        await client.close();
    }
};

const sendFromBox = async (page: Page, text: string, count: number) => {
    await page.getByRole("combobox").fill(text);
    await page.getByRole("button", { name: "Send" }).click();
    await expect(page.getByRole("log").getByTestId("team-chat-message")).toHaveCount(count);
};

const hire = async (page: Page, name: string, role?: string) => {
    await page.goto(role ? "/team/hire" : "/team/hire-secretary");
    await page.locator("input:visible").first().fill(name);
    const careful = page.getByText("careful", { exact: true });
    if (await careful.count()) await careful.click();
    if (role) await page.getByRole("radiogroup", { name: "Role" }).getByText(role, { exact: true }).click();
    await page.getByRole("button", { name: role ? /Hire agent/ : /Hire secretary/ }).click();
    await page.waitForURL(/\/team\/[0-9a-f]{24}$/);
    return page.url().split("/").pop() as string;
};

//-- the shared code as the console's dev server serves it (the key helper is taken at the address the page loaded it
//-- from: after a hot reload that address has a version, and another one would be a second, locked copy)
const COMMON = "/@fs" + new URL("../../../shared/common/src/index.ts", import.meta.url).pathname;

interface MadeKey {
    agentId: string;
    computerId: string;
    keyId: string;
    encryptionPublicKey: string;
    signingPublicKey: string;
    endorsement: string;
    signingPrivate: JsonWebKey;
}

//-- a key pair per agent, endorsed with the company key (Give computer does this in the console)
const makeKeys = (page: Page, agents: { agentId: string; computerId: string }[]) =>
    page.evaluate(
        async ({ agents, common }) => {
            const c = await import(/* @vite-ignore */ common);
            const { isUnlocked, unlockedKeys } = await import(/* @vite-ignore */ performance.getEntriesByType("resource").map((entry) => entry.name).find((name) => name.includes("/src/helpers/keys.ts")) || "/src/helpers/keys.ts");
            //-- the console opens the company key from this device's store just after the page loads
            for (let wait = 0; !isUnlocked() && wait < 100; wait++) await new Promise((done) => setTimeout(done, 100));
            const keys = unlockedKeys();
            const made = [];
            for (const agent of agents) {
                const encryption = (await crypto.subtle.generateKey({ name: "X25519" }, true, ["deriveBits"])) as CryptoKeyPair;
                const signing = (await crypto.subtle.generateKey({ name: "Ed25519" }, true, ["sign", "verify"])) as CryptoKeyPair;
                const encryptionPublicKey = c.toBase64Url(new Uint8Array(await crypto.subtle.exportKey("raw", encryption.publicKey)));
                const signingPublicKey = c.toBase64Url(new Uint8Array(await crypto.subtle.exportKey("raw", signing.publicKey)));
                const claim = await c.agentKeyClaim(keys.id, { ...agent, encryptionPublicKey, signingPublicKey });
                made.push({
                    ...agent,
                    keyId: claim.keyId,
                    encryptionPublicKey,
                    signingPublicKey,
                    endorsement: await c.endorseAgentKey(keys.signing.privateKey, claim),
                    signingPrivate: await crypto.subtle.exportKey("jwk", signing.privateKey),
                });
            }
            return made;
        },
        { agents, common: COMMON },
    );

//-- what an agent writes on the team chat, sealed as the runtime seals it: for the company key and the other agents
const sealAsAgent = (page: Page, writer: MadeKey, readers: MadeKey[], thread: string, dedupeKey: string, text: string) =>
    page.evaluate(
        async ({ writer, readers, thread, dedupeKey, text, common }) => {
            const c = await import(/* @vite-ignore */ common);
            const { unlockedKeys, unlockedTenantId } = await import(/* @vite-ignore */ performance.getEntriesByType("resource").map((entry) => entry.name).find((name) => name.includes("/src/helpers/keys.ts")) || "/src/helpers/keys.ts");
            const keys = unlockedKeys();
            const signingKey = await crypto.subtle.importKey("jwk", writer.signingPrivate, { name: "Ed25519" }, false, ["sign"]);
            const recipients = [c.tenantRecipient(keys)];
            for (const reader of readers) {
                recipients.push({ id: reader.keyId, publicKey: await crypto.subtle.importKey("raw", c.fromBase64Url(reader.encryptionPublicKey), { name: "X25519" }, true, []) });
            }
            return c.sealJson({ text }, { context: c.contentContext.relay(unlockedTenantId(), thread, dedupeKey), recipients, writer: { id: writer.keyId, signingKey } });
        },
        { writer, readers, thread, dedupeKey, text, common: COMMON },
    );

test("Focus Mode: locked in Setup Mode, then each project's team chat", async ({ page }) => {
    const owner = await newOwner("focus");
    test.info().annotations.push({ type: "owner", description: owner.email });

    await test.step("sign in and set up the company", async () => {
        await page.goto("/login");
        await page.evaluate((session) => localStorage.setItem("af.console.session", JSON.stringify(session)), owner.session);
        await page.goto("/welcome");
        await page.getByRole("textbox").first().fill("E2E Focus");
        await page.getByRole("checkbox").check();
        await page.getByRole("button", { name: /Continue/ }).click();
        await page.getByRole("button", { name: /recovery code only/i }).click();
        const code = (await page.locator("body").innerText()).match(/([A-Z0-9]{4}-){7}[A-Z0-9]{4}/)?.[0];
        expect(code, "a recovery code is shown").toBeTruthy();
        await page.getByRole("textbox").last().fill(code!.split("-").pop()!);
        await page.getByRole("button", { name: /Finish setup/ }).click();
        await page.waitForURL(/\/company/);
    });

    const modes = page.getByRole("group", { name: "Console mode" });
    const focusButton = modes.getByRole("button", { name: /Focus/ });

    //-- the footer: the switch on its own row; under it the theme and the language, and sign out at the end
    const foot = page.locator(".af-foot");
    const box = async (name: string | RegExp) => (await foot.getByRole("button", { name }).boundingBox())!;
    const footer = async () => ({ focus: await box(/Focus|Tập trung/), theme: await box(/Switch to (dark|light) mode|giao diện/), signOut: await box(/Sign out|Đăng xuất/) });
    let english: Awaited<ReturnType<typeof footer>>;

    await test.step("a new company is in Setup Mode, Focus locked", async () => {
        await expect(modes.getByRole("button", { name: "Setup" })).toHaveAttribute("aria-pressed", "true");
        await expect(focusButton).toHaveAttribute("aria-pressed", "false");
        english = await footer();
        expect(english.theme.y).toBeGreaterThan(english.focus.y + english.focus.height);
        expect(english.signOut.x).toBeGreaterThan(english.theme.x);
        await expect(foot.getByRole("button", { name: "Sign out" })).toHaveText("Sign out");
        await foot.screenshot({ path: `${SHOTS}/01b-footer-en.png` });
        await shot(page, "01-setup-mode-focus-locked");
    });

    await test.step("Focus while locked explains how to unlock it", async () => {
        await focusButton.click();
        const dialog = page.getByRole("dialog");
        await expect(dialog.getByText("Work with your team, one chat per project")).toBeVisible();
        await expect(dialog.getByText("Hire a secretary")).toBeVisible();
        await expect(dialog.getByText("Set up memory")).toBeVisible();
        await shot(page, "02-focus-locked-dialog");
        await dialog.getByRole("button", { name: "Got it" }).click();
        await expect(dialog).toBeHidden();
        await expect(page).toHaveURL(/\/company/);
    });

    await test.step("sign out is an icon that asks first", async () => {
        await page.getByRole("button", { name: "Sign out" }).click();
        const dialog = page.getByRole("dialog");
        await expect(dialog.getByText(/Sign out of E2E Focus\?/)).toBeVisible();
        await shot(page, "03-sign-out-confirm");
        await dialog.getByRole("button", { name: "Cancel" }).click();
        await expect(dialog).toBeHidden();
    });

    const { ObjectId } = await import("mongodb");
    const tenantId = await test.step("AI provider and memory (hiring needs them)", async () => {
        const { client, db } = await database();
        try {
            const member = await db.collection("tenantmember").findOne({ userId: new ObjectId(owner.userId) });
            const now = new Date();
            //-- what Add provider leaves once the key checks out (no real model call here)
            await db.collection("aiprovider").insertOne({ tenantId: member!.tenantId, type: "LITELLM", status: "VALID", keyMask: "sk-…e2e", baseUrl: "http://localhost:4000", models: ["claude-haiku-5-5"], priority: 0, createdAt: now, lastModified: now, __v: 0 });
            await page.goto("/company/settings?sec=memory");
            await page.getByRole("button", { name: "Use platform storage" }).click();
            await expect(page.getByText(/^active$/i)).toBeVisible();
            return member!.tenantId as InstanceType<typeof ObjectId>;
        } finally {
            await client.close();
        }
    });

    const team = await test.step("a secretary, a PM and an engineer on a project", async () => {
        const secretary = await hire(page, "Sasha");
        const pm = await hire(page, "Pam", "Project manager");
        const engineer = await hire(page, "Eli", "Engineer");
        await page.goto("/projects/new");
        await page.getByPlaceholder("marketing-site").fill("textkit");
        await page.getByPlaceholder("What should this project achieve? The team reads this first.").fill("textkit: a small, well-tested Python library of text helpers.");
        await page.getByRole("button", { name: /Eli/ }).click();
        await page.getByRole("button", { name: "Create project" }).click();
        await page.waitForURL(/\/projects\/[0-9a-f]{24}$/);
        const projectId = page.url().split("/").pop() as string;
        return { secretary, pm, engineer, projectId };
    });

    await test.step("still locked: nobody is on a computer yet", async () => {
        await page.goto("/company");
        await focusButton.click();
        await shot(page, "04-focus-locked-partly-done");
        await page.getByRole("dialog").getByRole("button", { name: "Got it" }).click();
    });

    //-- what fleet-host and the AI provider check would do: computers, the agents set up on them, their keys
    const { client, db } = await database();
    const keys: Record<string, MadeKey> = {};
    try {
        const now = new Date();
        const agents = [team.secretary, team.pm, team.engineer];
        const placed = [];
        for (const [index, agentId] of agents.entries()) {
            const computerId = new ObjectId();
            await db.collection("computer").insertOne({ _id: computerId, tenantId, name: `e2e-focus-${index}`, active: true, status: "ONLINE", kind: "DOCKER", agentId, lastSeenAt: now, createdAt: now, lastModified: now, __v: 0 });
            await db.collection("agent").updateOne({ _id: new ObjectId(agentId) }, { $set: { computerId, computerSince: now, status: "AVAILABLE", runtimeSeenAt: now } });
            placed.push({ agentId, computerId: computerId.toHexString() });
        }
        await page.goto("/company");
        for (const made of await makeKeys(page, placed)) {
            keys[made.agentId] = made;
            await db.collection("agentkey").insertOne({
                tenantId,
                agentId: new ObjectId(made.agentId),
                computerId: new ObjectId(made.computerId),
                keyId: made.keyId,
                encryptionPublicKey: made.encryptionPublicKey,
                signingPublicKey: made.signingPublicKey,
                status: "ACTIVE",
                endorsement: made.endorsement,
                endorsedAt: now,
                createdAt: now,
                lastModified: now,
                __v: 0,
            });
        }
        await db.collection("attention").insertOne({ tenantId, kind: "QUESTION", state: "OPEN", title: "Publish textkit to PyPI under the company account?", agentId: team.pm, projectId: team.projectId, createdAt: now, lastModified: now, __v: 0 });

        //-- the PM and the engineer already talked on the team chat
        const thread = `team:${team.projectId}`;
        const all = Object.values(keys);
        const say = async (from: string, to: string[], text: string, minutesAgo: number, mentions: string[] = []) => {
            const dedupeKey = `e2e-${new ObjectId().toHexString()}`;
            const at = new Date(Date.now() - minutesAgo * 60_000);
            const envelope = await sealAsAgent(page, keys[from], all.filter((key) => key.agentId !== from), thread, dedupeKey, text);
            await db.collection("relaymessage").insertOne({ tenantId, threadKey: thread, fromAgentId: from, toAgentIds: to, projectId: team.projectId, mentionAgentIds: mentions, dedupeKey, envelope, createdAt: at, lastModified: at, __v: 0 });
        };
        await say(team.pm, [team.engineer], "Morning team. @Eli please start on `slugify` today: lowercase, ASCII, Vietnamese accents removed.", 42, [team.engineer]);
        await say(team.engineer, [team.pm], "On it. I'll put the tests in first:\n\n- `slugify(\"Xin chào thế giới\") == \"xin-chao-the-gioi\"`\n- empty text gives an empty slug", 38, [team.pm]);
        await say(team.secretary, [team.pm], "@Pam the tenant owner asked for a status note by Friday.", 12, [team.pm]);
    } finally {
        await client.close();
    }

    await test.step("all set: Focus Mode opens on the project's team chat", async () => {
        //-- signing in lands on the company page; with Focus unlocked the console goes on to the last project's chat
        await page.goto("/company");
        await page.waitForURL(new RegExp(`/focus/${team.projectId}$`));
        await expect(focusButton).toHaveAttribute("aria-pressed", "true");
        const nav = page.getByRole("navigation");
        await expect(nav.getByText("textkit")).toBeVisible();
        await expect(nav.getByText("Need attention")).toBeVisible();
        const log = page.getByRole("log");
        await expect(log.getByTestId("team-chat-message")).toHaveCount(3);
        await expect(log.getByText(/please start on/)).toBeVisible();
        await expect(log.getByText("can't be read", { exact: false })).toHaveCount(0);
        //-- the project's name and its members on one row: the name at the start, the members at the end, centred
        const head = (await page.locator(".team-chat-head").boundingBox())!;
        const title = (await page.locator(".team-chat-head h1").boundingBox())!;
        const people = (await page.getByRole("list", { name: "On this chat" }).boundingBox())!;
        expect(Math.abs(title.y + title.height / 2 - (people.y + people.height / 2))).toBeLessThanOrEqual(1);
        expect(Math.round(title.x)).toBe(Math.round(head.x));
        expect(Math.round(people.x + people.width)).toBe(Math.round(head.x + head.width));
        await shot(page, "05-focus-mode-team-chat");
    });

    await test.step("nobody tagged yet: it goes to the PM, and the placeholder says so", async () => {
        await expect(page.getByRole("combobox")).toHaveAttribute("placeholder", /goes to Pam\./);
        await sendFromBox(page, "Morning all, any blockers?", 4);
        expect((await lastFromMe(team.projectId))?.toAgentIds).toEqual([team.pm]);
    });

    await test.step("@ suggests the project's members", async () => {
        const box = page.getByRole("combobox");
        await box.click();
        await box.pressSequentially("Thanks both. @");
        const list = page.getByRole("listbox", { name: "Mention a teammate" });
        await expect(list.getByRole("option")).toHaveCount(3);
        await shot(page, "06-mention-suggestions");
        await box.pressSequentially("e");
        await expect(list.getByRole("option")).toHaveCount(1);
        await box.press("Enter");
        await expect(box).toHaveValue("Thanks both. @Eli ");
        await box.pressSequentially("can you add a test for ß as well?");
        await shot(page, "07-mention-picked");
    });

    await test.step("the message goes to the one it mentions", async () => {
        const sent = page.waitForResponse((response) => response.url().endsWith(`/project/${team.projectId}/team-chat`) && response.request().method() === "POST");
        await page.getByRole("button", { name: "Send" }).click();
        expect((await sent).ok()).toBeTruthy();
        await expect(page.getByRole("log").getByTestId("team-chat-message")).toHaveCount(5);
        const mine = await lastFromMe(team.projectId);
        expect(mine?.toAgentIds).toEqual([team.engineer]);
        expect(mine?.mentionAgentIds).toEqual([team.engineer]);
        await shot(page, "08-sent-to-eli");
    });

    await test.step("no mention after a tag: it follows the last one tagged", async () => {
        await expect(page.getByRole("combobox")).toHaveAttribute("placeholder", /goes to Eli\./);
        await sendFromBox(page, "What's left before the v0.1 release?", 6);
        expect((await lastFromMe(team.projectId))?.toAgentIds).toEqual([team.engineer]);
        await shot(page, "08b-follows-eli");
    });

    await test.step("tagging someone else switches it, and a reload keeps it", async () => {
        await sendFromBox(page, "@Sasha can you draft the release note?", 7);
        await expect(page.getByRole("combobox")).toHaveAttribute("placeholder", /goes to Sasha\./);
        await page.reload();
        await expect(page.getByRole("log").getByTestId("team-chat-message")).toHaveCount(7);
        await expect(page.getByRole("combobox")).toHaveAttribute("placeholder", /goes to Sasha\./);
        await sendFromBox(page, "Thanks, no rush.", 8);
        expect((await lastFromMe(team.projectId))?.toAgentIds).toEqual([team.secretary]);
        await shot(page, "08c-follows-sasha");
    });

    await test.step("the last tag is older than the loaded page: it still follows it", async () => {
        const { client, db } = await database();
        try {
            const template = await db.collection("relaymessage").findOne({ threadKey: `team:${team.projectId}`, fromAgentId: team.pm });
            const rows = Array.from({ length: 25 }, (_, index) => {
                const { _id, ...rest } = template!;
                const at = new Date(Date.now() + (index + 1) * 1000);
                return { ...rest, dedupeKey: `e2e-late-${index}-${new ObjectId().toHexString()}`, mentionAgentIds: [], createdAt: at, lastModified: at };
            });
            await db.collection("relaymessage").insertMany(rows);
        } finally {
            await client.close();
        }
        await page.reload();
        await expect(page.getByRole("log").getByTestId("team-chat-message")).toHaveCount(20);
        await expect(page.getByRole("combobox")).toHaveAttribute("placeholder", /goes to Sasha\./);
        await sendFromBox(page, "Any news on the note?", 21);
        expect((await lastFromMe(team.projectId))?.toAgentIds).toEqual([team.secretary]);
        await shot(page, "08d-follows-sasha-beyond-page");
        const cleanup = await database();
        try {
            await cleanup.db.collection("relaymessage").deleteMany({ dedupeKey: /^e2e-late-/ });
        } finally {
            await cleanup.client.close();
        }
    });

    //-- Enter is a new line and never sends; the Send button is the only way to send (desktop and phone)
    const enterIsNewline = async (count: number) => {
        const field = page.getByRole("combobox");
        await field.fill("");
        await field.pressSequentially("first line");
        await field.press("Enter");
        await field.pressSequentially("second line");
        await expect(field).toHaveValue("first line\nsecond line");
        await page.waitForTimeout(500);
        await expect(page.getByRole("log").getByTestId("team-chat-message")).toHaveCount(count);
        await page.getByRole("button", { name: "Send" }).click();
        await expect(page.getByRole("log").getByTestId("team-chat-message")).toHaveCount(count + 1);
        await expect(field).toHaveValue("");
    };

    //-- a pasted file is picked like one from the attach button: the same chip, the same upload on Send
    const pasteFile = async (name: string) => {
        const field = page.getByRole("combobox");
        await field.fill("keep this text");
        await field.evaluate((element, name) => {
            const png = Uint8Array.from(atob("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg=="), (char) => char.charCodeAt(0));
            const data = new DataTransfer();
            data.items.add(new File([png], name, { type: "image/png" }));
            element.dispatchEvent(new ClipboardEvent("paste", { clipboardData: data, bubbles: true, cancelable: true }));
        }, name);
        const chip = page.locator(".team-chat .chips .chip", { hasText: name });
        await expect(chip).toBeVisible();
        await expect(field).toHaveValue("keep this text");
        return chip;
    };

    await test.step("Enter is a new line on desktop; only Send sends", async () => {
        await page.reload();
        await enterIsNewline(9);
    });

    await test.step("a pasted image attaches like the attach button", async () => {
        const chip = await pasteFile("pasted-shot.png");
        await page.locator(".team-chat input[type=file]").setInputFiles({ name: "picked-shot.png", mimeType: "image/png", buffer: Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==", "base64") });
        const picked = page.locator(".team-chat .chips .chip", { hasText: "picked-shot.png" });
        await expect(picked).toBeVisible();
        expect(await picked.evaluate((element) => element.className)).toBe(await chip.evaluate((element) => element.className));
        await chip.getByRole("button", { name: "Remove pasted-shot.png" }).click();
        await picked.getByRole("button", { name: "Remove picked-shot.png" }).click();
        await expect(page.locator(".team-chat .chips")).toHaveCount(0);
        await page.getByRole("combobox").fill("");
    });

    await test.step("phone (390x844): one Messenger-style row, wide, aligned, inside the screen", async () => {
        await page.setViewportSize({ width: 390, height: 844 });
        await page.reload();
        const field = page.getByRole("combobox");
        await expect(page.getByRole("log").getByTestId("team-chat-message")).toHaveCount(10);
        await shot(page, "12-mobile-390x844-empty");
        await field.fill("A longer message that needs\nmore than one line in the box\nand a third line to show it grows");
        await page.waitForTimeout(300);
        await shot(page, "12b-mobile-390x844-multiline");
        const rect = async (selector: string) => (await page.locator(selector).boundingBox())!;
        const textarea = await rect(".team-chat-compose textarea");
        const attach = await rect(".team-chat-compose .btn.attach");
        const send = await rect(".team-chat-compose .btn.send");
        const bottom = (box: { y: number; height: number }) => Math.round(box.y + box.height);
        expect(bottom(attach)).toBe(bottom(textarea));
        expect(bottom(send)).toBe(bottom(textarea));
        expect(textarea.width).toBeGreaterThan(390 * 0.6);
        expect(textarea.height).toBeGreaterThan(60);
        expect(attach.x).toBeLessThan(textarea.x);
        expect(send.x).toBeGreaterThan(textarea.x + textarea.width - 1);
        expect(await page.locator(".team-chat-compose .btn.send").evaluate((element) => getComputedStyle(element).backgroundColor)).toBe("rgba(0, 0, 0, 0)");
        await expect(page.getByRole("button", { name: "Send" })).toHaveCount(1);
        const page_ = await page.evaluate(() => ({ wide: document.documentElement.scrollWidth, high: document.documentElement.scrollHeight, inner: window.innerHeight }));
        expect(page_.wide).toBeLessThanOrEqual(390);
        expect(page_.high).toBeLessThanOrEqual(page_.inner);
        expect(bottom(textarea)).toBeLessThanOrEqual(844);
        //-- not much padding: the chat frame and the message list reach nearly the screen's edges
        const frame = await rect(".team-chat");
        expect(frame.x).toBeLessThanOrEqual(12);
        expect(390 - (frame.x + frame.width)).toBeLessThanOrEqual(12);
        expect(844 - bottom(textarea)).toBeLessThanOrEqual(16);
        const gap = (await rect(".team-chat-compose")).y - bottom(await rect(".team-chat-log"));
        expect(gap).toBeLessThanOrEqual(12);
        //-- empty: a short one-line placeholder, shown whole, and the box one line high
        await field.fill("");
        const placeholder = await field.evaluate((element: HTMLTextAreaElement) => {
            const style = getComputedStyle(element);
            const probe = document.createElement("span");
            probe.style.cssText = `position:absolute;visibility:hidden;white-space:nowrap;font:${style.font}`;
            probe.textContent = element.placeholder;
            document.body.append(probe);
            const width = probe.getBoundingClientRect().width;
            probe.remove();
            return { text: element.placeholder, width, room: element.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight), height: element.getBoundingClientRect().height };
        });
        expect(placeholder.width, placeholder.text).toBeLessThanOrEqual(placeholder.room);
        expect(placeholder.height).toBeLessThanOrEqual(44);
    });

    await test.step("phone: Enter is a new line, a pasted image attaches, only Send sends", async () => {
        await enterIsNewline(10);
        const chip = await pasteFile("pasted-phone.png");
        await shot(page, "12c-mobile-390x844-pasted");
        await chip.getByRole("button", { name: "Remove pasted-phone.png" }).click();
        await page.getByRole("combobox").fill("");
        await page.setViewportSize({ width: 1400, height: 1000 });
        await page.reload();
    });

    await test.step("the project's attention items, under it in the side panel", async () => {
        await page.getByRole("navigation").getByText("Need attention").click();
        await page.waitForURL(/\/focus\/[0-9a-f]{24}\/attention$/);
        await expect(page.getByText("Publish textkit to PyPI under the company account?")).toBeVisible();
        await shot(page, "09-need-attention");
    });

    await test.step("dark theme and Vietnamese", async () => {
        await page.goto(`/focus/${team.projectId}`);
        await page.getByRole("button", { name: /Switch to (dark|light) mode/ }).click();
        await page.getByRole("button", { name: /^Language/ }).click();
        await expect(page.getByRole("log").getByTestId("team-chat-message")).toHaveCount(11);
        await expect(page.getByRole("combobox")).toHaveAttribute("placeholder", /Nhắn cho nhóm/);
        await expect(page.getByRole("log").getByText("Bạn").first()).toBeVisible();
        //-- the side panel keeps its width, and the footer its layout
        expect((await page.locator(".af-aside").boundingBox())?.width).toBe(272);
        const vietnamese = await footer();
        expect(vietnamese.focus).toEqual(english.focus);
        expect(vietnamese.theme).toEqual(english.theme);
        expect(vietnamese.signOut.y).toBe(english.signOut.y);
        await foot.screenshot({ path: `${SHOTS}/10c-footer-vi.png` });
        await shot(page, "10-light-vietnamese");
        //-- a member on top opens the direct chat with them
        await page.getByRole("button", { name: /Pam/ }).first().click();
        await expect(page.locator(".chat-panel")).toBeVisible();
        await page.waitForTimeout(600); //-- the panel slides in
        await shot(page, "10b-direct-chat-from-team");
    });

    await test.step("Setup Mode again: the usual menu", async () => {
        await page.locator(".af-mode button").nth(1).click();
        await page.waitForURL(/\/company/);
        await shot(page, "11-back-to-setup-mode");
    });
});
