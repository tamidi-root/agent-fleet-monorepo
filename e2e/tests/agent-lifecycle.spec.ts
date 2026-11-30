import { expect, test, type Page } from "@playwright/test";
import { MongoClient, ObjectId } from "mongodb";

import { API_URL, CONSOLE_URL, E2E_DB } from "../playwright.config";
import { completeSetup, googleIdToken, signInConsole, signInWithNewCompany } from "../support/helpers.mjs";

//-- Delete an agent that never worked; deactivate / reactivate one that has (it keeps its computer and projects,
//-- but takes no new project, task or computer); a working agent finishes its work first.
const owner = `lifecycle-${Date.now()}@example.com`;

//-- what the UI can't produce yet (no agent runtime): an agent that worked, or is working
const setAgent = async (agentId: string, fields: Record<string, unknown>) => {
    const client = await MongoClient.connect(E2E_DB);
    try {
        await client.db().collection("agent").updateOne({ _id: new ObjectId(agentId) }, { $set: fields });
    } finally {
        await client.close();
    }
};

const hire = async (page: Page, name: string) => {
    await page.goto(`${CONSOLE_URL}/team/hire`);
    await page.fill("#nm", name);
    await page.getByRole("button", { name: "Hire agent →" }).click();
    await expect(page).toHaveURL(/\/team\/[a-f0-9]{24}$/);
    await expect(page.getByRole("heading", { name })).toBeVisible();
    return page.url().split("/").pop()!;
};

const statusCard = (page: Page) => page.locator("section", { has: page.locator("#c-status") });
const computerCard = (page: Page) => page.locator("section", { has: page.locator("#c-comp") });

test.describe.serial("agent lifecycle", () => {
    test.beforeEach(async ({ page }) => {
        if (test.info().title !== "set up a company") {
            await signInConsole(page, CONSOLE_URL, owner);
            await page.waitForURL(`${CONSOLE_URL}/company`);
        }
    });

    test("set up a company", async ({ page }) => {
        await signInWithNewCompany(page, CONSOLE_URL, { email: owner, company: "Lifecycle Co", domain: "fastmail.com" });
        await completeSetup(API_URL, owner);
    });

    test("an agent that never worked can be deleted; its email can be used again", async ({ page }) => {
        await hire(page, "Kai");
        await expect(statusCard(page).getByRole("button", { name: "Deactivate" })).toHaveCount(0);
        await statusCard(page).getByRole("button", { name: "Delete agent" }).click();

        const confirm = page.getByRole("dialog", { name: "Delete Kai?" });
        await expect(confirm).toContainText("never worked nor received messages");
        await confirm.getByRole("button", { name: "Delete agent" }).click();
        await expect(page).toHaveURL(`${CONSOLE_URL}/team`);
        await expect(page.locator("table")).not.toContainText("Kai");

        //-- kai@fastmail.com is free again
        await hire(page, "Kai");
    });

    test("an agent with history is deactivated, not deleted; deactivated, it gets no computer or project", async ({ page }) => {
        const id = await hire(page, "Nam");
        await setAgent(id, { lastActiveAt: new Date() });
        await page.reload();

        await expect(statusCard(page).getByRole("button", { name: "Delete agent" })).toHaveCount(0);
        await statusCard(page).getByRole("button", { name: "Deactivate" }).click();
        const confirm = page.getByRole("dialog", { name: "Deactivate Nam?" });
        await expect(confirm).toContainText("keeps its computer and stays on its projects");
        await confirm.getByRole("button", { name: "Deactivate" }).click();
        await expect(confirm).toBeHidden();

        await expect(statusCard(page)).toContainText("Deactivated");
        await expect(computerCard(page)).toContainText("A deactivated agent gets no computer");
        await expect(computerCard(page).getByRole("button", { name: "Assign computer" })).toHaveCount(0);

        //-- the backend refuses too, not just the UI
        const session = await (await fetch(`${API_URL}/session`, {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({ provider: "GOOGLE", data: [await googleIdToken(owner)] }),
        })).json();
        const token = session.accessToken.token as string;
        const me = await (await fetch(`${API_URL}/user/current`, { headers: { authorization: token } })).json();
        const headers = { authorization: token, "x-tenant-id": me.companies[0].id, "content-type": "application/json" };
        const giveComputer = await fetch(`${API_URL}/agent/${id}/computer`, { method: "PUT", headers, body: JSON.stringify({ computerId: "0".repeat(24) }) });
        expect((await giveComputer.json()).name).toBe("AGENT_INACTIVE");
        const newProject = await fetch(`${API_URL}/project`, { method: "POST", headers, body: JSON.stringify({ name: "Nope", engineerIds: [id] }) });
        expect((await newProject.json()).name).toBe("AGENT_INACTIVE");

        //-- not offered for a new project
        await page.goto(`${CONSOLE_URL}/projects/new`);
        await expect(page.getByRole("heading").first()).toBeVisible();
        await expect(page.locator("main")).not.toContainText("Nam");

        await page.goto(`${CONSOLE_URL}/team/${id}`);
        await statusCard(page).getByRole("button", { name: "Reactivate" }).click();
        await expect(statusCard(page)).toContainText("No computer");
        //-- can get a computer again
        await expect(computerCard(page)).not.toContainText("A deactivated agent gets no computer");
        await expect(computerCard(page).getByRole("button", { name: "Assign computer" })).toBeVisible();
        await expect(statusCard(page).getByRole("button", { name: "Deactivate" })).toBeVisible();
    });

    test("a working agent finishes its work before it is deactivated", async ({ page }) => {
        const id = await hire(page, "Tam");
        await setAgent(id, { lastActiveAt: new Date(), status: "WORKING" });
        await page.reload();

        await statusCard(page).getByRole("button", { name: "Deactivate" }).click();
        const confirm = page.getByRole("dialog", { name: "Deactivate Tam?" });
        await expect(confirm).toContainText("asked to finish its current work and sync its memory");
        await confirm.getByRole("button", { name: "Deactivate" }).click();

        //-- winding down until it reports done; the owner can choose not to wait
        await expect(statusCard(page)).toContainText("Deactivating");
        await expect(statusCard(page)).toContainText("is finishing its work and syncing its memory");
        await statusCard(page).getByRole("button", { name: "Finish now" }).click();
        await expect(statusCard(page)).toContainText("Deactivated");
        await expect(statusCard(page).getByRole("button", { name: "Reactivate" })).toBeVisible();
    });
});
