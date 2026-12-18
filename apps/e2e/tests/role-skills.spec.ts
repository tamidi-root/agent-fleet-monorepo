//-- Every agent of a role has the role's platform skills (set by the platform admin); the tenant owner gives company
//-- skills only (design/role-skills-routing-plan.md). The hire form asks for company skills only when the company has
//-- some; the agent's skills card shows the role's skills locked and the company skills to give.
//-- Against mocked API answers (lib/mock-console.ts): needs the console running (E2E_CONSOLE_URL) and nothing else.
import path from "node:path";
import { expect, type Page, test } from "@playwright/test";
import { API_URL, keepCompanyKey, mockConsole } from "../lib/mock-console";

const SHOT_DIR = process.env.E2E_SHOT_DIR || "test-results";
const ENGINEER_SKILLS = ["identity", "task-protocol", "review", "frontend", "backend"];
const PLATFORM = ENGINEER_SKILLS.map((skillId) => ({ skillId, displayName: skillId, currentVersion: 2 }));
const COMPANY = [
    { skillId: "acme-style", displayName: "Acme code style", currentVersion: 3, company: true },
    { skillId: "acme-release", displayName: "Acme release steps", currentVersion: 1, company: true },
];

//-- the body of each PUT or POST to `path`
const sent = (page: Page, method: string, path: string) => {
    const bodies: unknown[] = [];
    page.on("request", (request) => {
        if (request.method() === method && new URL(request.url()).pathname === path && request.url().startsWith(API_URL)) bodies.push(request.postDataJSON());
    });
    return bodies;
};

for (const width of [1400, 390]) {
    test(`hiring asks for no platform skills, and company skills only when there are some, at ${width}px`, async ({ page }) => {
        await page.setViewportSize({ width, height: 900 });
        await mockConsole(page, { catalogSkills: PLATFORM, roleSkills: { ENGINEER: ENGINEER_SKILLS } });
        await keepCompanyKey(page);
        await page.goto("/team/hire?role=ENGINEER");
        await expect(page.getByRole("radiogroup", { name: "Role" })).toBeVisible();
        await expect(page.getByText("Company skills", { exact: true })).toHaveCount(0);
        await expect(page.getByText(/Packs ·/)).toHaveCount(0);
        await expect(page.getByText("5 (0 company)")).toBeVisible();
        await page.screenshot({ path: path.join(SHOT_DIR, `hire-no-company-skills-${width}.png`), fullPage: true });
    });

    test(`hiring gives the picked company skills at ${width}px`, async ({ page }) => {
        await page.setViewportSize({ width, height: 900 });
        await mockConsole(page, { catalogSkills: [...PLATFORM, ...COMPANY], roleSkills: { ENGINEER: ENGINEER_SKILLS } });
        const hires = sent(page, "POST", "/agent");
        await keepCompanyKey(page);
        await page.goto("/team/hire?role=ENGINEER");
        await expect(page.getByText("Company skills", { exact: true })).toBeVisible();
        //-- the platform skills are not offered: they come with the role
        await expect(page.getByRole("button", { name: "frontend", exact: true })).toHaveCount(0);
        await page.getByRole("button", { name: "acme-style", exact: true }).click();
        await expect(page.getByRole("button", { name: "acme-style", exact: true })).toHaveAttribute("aria-pressed", "true");
        await expect(page.getByText("6 (1 company)")).toBeVisible();
        await page.screenshot({ path: path.join(SHOT_DIR, `hire-company-skills-${width}.png`), fullPage: true });

        await page.locator("input:visible").first().fill("Eli");
        await page.getByRole("button", { name: /Hire agent/ }).click();
        await expect.poll(() => hires.length).toBe(1);
        expect(hires[0]).toMatchObject({ name: "Eli", role: "ENGINEER", companySkills: ["acme-style"] });
        expect(hires[0]).not.toHaveProperty("skills");
    });

    test(`an agent's skills card locks the role's skills and gives company skills at ${width}px`, async ({ page }) => {
        await page.setViewportSize({ width, height: 900 });
        const detail = {
            id: "a1", name: "Eli", role: "ENGINEER", status: "AVAILABLE", autoUpdateSkills: true, budgetCents: 2000, spendCents: 0, inboxCount: 0, deletable: true, createdAt: Date.now(),
            skills: [...ENGINEER_SKILLS.map((skillId) => ({ skillId, version: 2, currentVersion: 2, required: true })), { skillId: "acme-style", version: 3, currentVersion: 3, required: false }],
        };
        await mockConsole(page, { catalogSkills: [...PLATFORM, ...COMPANY], roleSkills: { ENGINEER: ENGINEER_SKILLS }, agents: { a1: detail } });
        const updates = sent(page, "PUT", "/agent/a1");
        await keepCompanyKey(page);
        await page.goto("/team/a1");
        const card = page.locator("section", { has: page.getByRole("heading", { name: "// Skills" }) });
        await expect(card.getByText("Comes with the Engineer role · set by the platform")).toBeVisible();
        await expect(card.getByText("frontend@2")).toBeVisible();
        await expect(card.getByText("acme-style@3")).toBeVisible();
        await card.scrollIntoViewIfNeeded();
        await page.screenshot({ path: path.join(SHOT_DIR, `agent-skills-${width}.png`), fullPage: true });

        await card.getByRole("button", { name: "Edit" }).click();
        await expect(card.getByText("Company skills · click to give or take back")).toBeVisible();
        //-- only company skills toggle; the role's stay locked
        await expect(card.getByRole("button", { name: /^frontend/ })).toHaveCount(0);
        await card.getByRole("button", { name: "acme-release@1" }).click();
        await page.screenshot({ path: path.join(SHOT_DIR, `agent-skills-edit-${width}.png`), fullPage: true });
        await card.getByRole("button", { name: "Save" }).click();
        await expect.poll(() => updates.length).toBe(1);
        expect(updates[0]).toEqual({ companySkills: ["acme-style", "acme-release"] });
    });
}
