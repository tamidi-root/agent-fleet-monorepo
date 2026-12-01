import { generateKeyPairSync, sign } from "node:crypto";

import { expect, test, type Page } from "@playwright/test";
import { MongoClient, ObjectId } from "mongodb";

import { API_URL, CONSOLE_URL, E2E_DB } from "../playwright.config";
import { completeSetup, consoleApi, signInConsole, signInWithNewCompany } from "../support/helpers.mjs";

//-- Computers (docs/computer-registration.md): Add computer → a machine registers with the single-use token →
//-- Give / Take back → Remove → the machine acknowledges and the record leaves the tenant's view.
const owner = `computers-${Date.now()}@example.com`;

//-- a stand-in for fleet-host: an Ed25519 key, signed requests as in shared/common/src/host-protocol.ts
const machine = () => {
    const { privateKey, publicKey } = generateKeyPairSync("ed25519");
    const signed = (prefix: string, computerId: string) => {
        const ts = Date.now();
        return { computerId, ts, signature: sign(null, Buffer.from(`${prefix}.${computerId}.${ts}`), privateKey).toString("base64") };
    };
    return {
        publicKey: publicKey.export({ type: "spki", format: "der" }).toString("base64"),
        session: (computerId: string) => ({ ...signed("fleet-host-session", computerId), version: "0.1.0" }),
        removedAck: (computerId: string) => signed("fleet-host-removed-ack", computerId),
    };
};

const post = async (path: string, body: unknown, token?: string) => {
    const res = await fetch(`${API_URL}${path}`, {
        method: "POST",
        headers: { "content-type": "application/json", ...(token && { authorization: `Bearer ${token}` }) },
        body: JSON.stringify(body),
    });
    return { status: res.status, body: await res.json() };
};

const openComputers = async (page: Page) => {
    await signInConsole(page, CONSOLE_URL, owner);
    await page.waitForURL(`${CONSOLE_URL}/company`);
    //-- its own menu entry, under Company
    await page.locator(".af-nav").getByRole("link", { name: "Computers" }).click();
    await expect(page).toHaveURL(`${CONSOLE_URL}/computers`);
    await expect(page.getByRole("button", { name: "Add computer" })).toBeVisible();
};

const row = (page: Page, name: string) => page.locator("tbody tr", { hasText: name });

//-- Add computer → the token in the register command
const addComputer = async (page: Page, name: string) => {
    await page.getByRole("button", { name: "Add computer" }).click();
    await page.fill("#ac-name", name);
    await page.getByRole("button", { name: "Continue" }).click();
    const register = page.locator("pre.code", { hasText: "fleet-host register --token" });
    await expect(register).toBeVisible();
    const token = (await register.innerText()).match(/flreg_[0-9a-f]{32}/)?.[0];
    expect(token).toBeTruthy();
    return { token: token!, dialog: page.getByRole("dialog") };
};

test.describe.serial("computers", () => {
    let computerId = "";
    let key: ReturnType<typeof machine>;

    test("set up a company", async ({ page }) => {
        await signInWithNewCompany(page, CONSOLE_URL, { email: owner, company: "Computers Co", domain: "proton.me" });
        //-- the computer comes from this test
        await completeSetup(API_URL, owner, { computer: false });
    });

    test("Add computer: the name first, then the commands for each OS with a single-use token", async ({ page }) => {
        await openComputers(page);
        const { token, dialog } = await addComputer(page, "home-server-1");

        //-- the dialog opens on the visitor's OS (Playwright's Chrome says Windows)
        await dialog.getByRole("tab", { name: "macOS / Linux" }).click();
        await expect(dialog).toContainText("curl -fsSL https://get.staging.agents.tamidi.com/install.sh | sudo sh");
        //-- the company key's fingerprint is pinned in the command, from the key this browser holds
        const { headers } = await consoleApi(API_URL, owner);
        const fingerprint = (await (await fetch(`${API_URL}/tenant/current`, { headers })).json()).keyFingerprint;
        expect(fingerprint).toMatch(/^[A-Za-z0-9_-]{43}$/);
        //-- and a one-time secret made in this browser: fleet-host proves its own key with it (design/encryption-plan.md §10)
        await expect(dialog).toContainText(new RegExp(`sudo fleet-host register --token ${token} --tenant-key ${fingerprint} --secret [0-9a-f]{64} --api ${API_URL.replace(/[.:/]/g, "\\$&")}`));
        //-- fleet-host checks the platform's company key against it before using the token
        const preview = await (await fetch(`${API_URL}/host/register/preview`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ token }) })).json();
        expect(preview.tenantKey.fingerprint).toBe(fingerprint);
        await dialog.getByRole("tab", { name: "Windows" }).click();
        await expect(dialog).toContainText("irm https://get.staging.agents.tamidi.com/install.ps1 | iex");
        await expect(dialog).toContainText(`fleet-host register --token ${token}`);
        await expect(dialog).toContainText("expires in 24 hours");
        await dialog.getByRole("button", { name: "Done" }).click();

        await expect(row(page, "home-server-1")).toContainText("Waiting");
        await expect(row(page, "home-server-1")).toContainText("waiting for registration");

        //-- the name is taken while the computer exists
        await page.getByRole("button", { name: "Add computer" }).click();
        await page.fill("#ac-name", "home-server-1");
        await page.getByRole("button", { name: "Continue" }).click();
        await expect(page.locator("#ac-name-help")).toHaveText("home-server-1 is already used by another computer");
        await page.getByRole("dialog").getByRole("button", { name: "Cancel" }).click();

        //-- the machine: preview, register (the token works once), sign in, heartbeat
        key = machine();
        expect((await post("/host/register/preview", { token })).body).toMatchObject({ name: "home-server-1" });
        const facts = { kind: "DOCKER", os: "Ubuntu 24.04.3 LTS (Noble Numbat)", arch: "x64", cores: 8, memoryGb: 32, diskTotalGb: 500, containerRuntime: "docker", browser: true };
        const registered = await post("/host/register", { token, publicKey: key.publicKey, version: "0.1.0", ...facts });
        expect(registered.status).toBe(200);
        computerId = registered.body.computerId;
        expect((await post("/host/register", { token, publicKey: key.publicKey, version: "0.1.0", ...facts })).body.name).toBe("TOKEN_INVALID");

        const session = await post("/host/session", key.session(computerId));
        expect(session.body.removed).toBe(false);
        expect((await post("/host/heartbeat", { version: "0.1.0", cpuPct: 21.5, ramPct: 40 }, session.body.accessToken)).body).toEqual({ removed: false, agents: [] });

        await page.reload();
        await expect(row(page, "home-server-1")).toContainText("Online");
        await expect(row(page, "home-server-1")).toContainText("free");
        await expect(row(page, "home-server-1")).toContainText("Ubuntu 24.04");

        //-- a long spec line wraps instead of scrolling the table sideways
        await page.setViewportSize({ width: 1280, height: 900 });
        const scroller = page.locator("table").locator("xpath=..");
        await expect.poll(() => scroller.evaluate((el) => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(0);
        await expect(page.locator("thead th")).toHaveText(["Computer", "Status", "Assignment", "CPU", "RAM", "Disk", "Actions"]);
    });

    test("a computer in use can't be removed: take it back first", async ({ page }) => {
        await signInConsole(page, CONSOLE_URL, owner);
        await page.waitForURL(`${CONSOLE_URL}/company`);

        await page.goto(`${CONSOLE_URL}/team/hire`);
        await page.fill("#nm", "Minh");
        await page.getByRole("button", { name: "Hire agent →" }).click();
        await expect(page).toHaveURL(/\/team\/[a-f0-9]{24}$/);
        const agentUrl = page.url();

        //-- the computer is picked in a modal
        await page.getByRole("button", { name: "Assign computer" }).click();
        const picker = page.getByRole("dialog", { name: "Give Minh a computer" });
        await expect(picker).toBeVisible();
        await picker.locator("label.opt", { hasText: "home-server-1" }).click();
        await picker.getByRole("button", { name: "Save" }).click();
        await expect(picker).toBeHidden();
        await expect(page.getByRole("button", { name: "Take back computer" })).toBeVisible();
        //-- no moving: an agent with a computer can only give it back
        const computerCard = page.locator("section", { has: page.locator("#c-comp") });
        await expect(computerCard.getByRole("button", { name: "Edit" })).toHaveCount(0);
        await expect(computerCard.getByRole("button", { name: "Assign computer" })).toHaveCount(0);

        await page.goto(`${CONSOLE_URL}/computers`);
        await expect(row(page, "home-server-1")).toContainText("Minh");
        await expect(row(page, "home-server-1").getByRole("button", { name: "Remove" })).toBeDisabled();

        //-- Minh is in the middle of work (no agent runtime yet: set directly)
        const client = await MongoClient.connect(E2E_DB);
        await client.db().collection("agent").updateOne({ _id: new ObjectId(agentUrl.split("/").pop()) }, { $set: { status: "WORKING", lastActiveAt: new Date() } });
        await client.close();

        await page.goto(agentUrl);
        await page.getByRole("button", { name: "Take back computer" }).click();
        //-- confirmed in the console's own modal, not a browser dialog
        const takeBack = page.getByRole("dialog", { name: "Take back Minh's computer?" });
        await takeBack.getByRole("button", { name: "Take back computer" }).click();
        await expect(takeBack).toBeHidden();

        //-- it finishes its work first; the owner can choose not to wait
        await expect(page.locator("section", { has: page.locator("#c-comp") })).toContainText("before it hands back its computer");
        await page.getByRole("button", { name: "Finish now" }).click();
        await expect(page.getByRole("button", { name: "Assign computer" })).toBeVisible();

        await page.goto(`${CONSOLE_URL}/computers`);
        await expect(row(page, "home-server-1")).toContainText("free");
        await expect(row(page, "home-server-1").getByRole("button", { name: "Remove" })).toBeEnabled();
    });

    test("Remove → the machine acknowledges → gone; the name can be used again", async ({ page }) => {
        await openComputers(page);

        await row(page, "home-server-1").getByRole("button", { name: "Remove" }).click();
        await page.getByRole("dialog", { name: "Remove home-server-1?" }).getByRole("button", { name: "Remove" }).click();
        await expect(row(page, "home-server-1")).toContainText("Removed");
        await expect(row(page, "home-server-1")).toContainText("waiting for the machine to clean up");

        //-- the machine connects again: told it was removed, no session; it acknowledges
        expect((await post("/host/session", key.session(computerId))).body).toEqual({ removed: true });
        expect((await post("/host/removed-ack", key.removedAck(computerId))).body).toEqual({ ok: true });
        expect((await post("/host/session", key.session(computerId))).body.name).toBe("UNKNOWN_COMPUTER");

        await page.reload();
        await expect(page.getByRole("button", { name: "Add computer" })).toBeVisible();
        await expect(row(page, "home-server-1")).toHaveCount(0);

        //-- a new computer may take the name
        const { dialog } = await addComputer(page, "home-server-1");
        await dialog.getByRole("button", { name: "Done" }).click();
        await expect(row(page, "home-server-1")).toContainText("Waiting");
    });

    test("an invitation that is not used can be cancelled", async ({ page }) => {
        await openComputers(page);
        const { token, dialog } = await addComputer(page, "spare-1");
        await dialog.getByRole("button", { name: "Done" }).click();

        await row(page, "spare-1").getByRole("button", { name: "Cancel" }).click();
        await page.getByRole("dialog", { name: "Cancel spare-1?" }).getByRole("button", { name: "Cancel registration" }).click();
        await expect(row(page, "spare-1")).toHaveCount(0);
        expect((await post("/host/register/preview", { token })).body.name).toBe("TOKEN_INVALID");
    });
});
