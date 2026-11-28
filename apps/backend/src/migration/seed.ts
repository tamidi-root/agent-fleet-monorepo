import { Role } from "common";

//-- Seed data for the first platform migration (kept apart from the generated scripts).

export const SYSTEM_SETTING_DEFAULTS = {
    PRICE_PER_MEMBER_CENTS: 100,
    PRICE_PER_COMPUTER_CENTS: 50,
    PRORATION: "daily, from create date",
    BILLING_PROVIDER: "Stripe",
    BILLING_ACCOUNT: "",
    BILLING_EMAIL: "",
    CURRENCY: "USD",
    INVOICE_DAY: 1,
    RATE_REQUESTS_PER_MIN_PER_AGENT: 60,
    RATE_TOKENS_PER_MIN_PER_TENANT: 400000,
    RATE_CONCURRENT_TASKS_PER_AGENT: 2,
    RATE_RELAY_MESSAGES_PER_MIN_PER_TENANT: 120,
    MAX_AGENTS_PER_TENANT: 25,
    MAX_COMPUTERS_PER_TENANT: 10,
};

//-- [skillId, display name, description, needs]
export const SKILL_CATALOG: [string, string, string, string[]][] = [
    ["team-chat", "Team chat", "Talks in project channels and threads, answers mentions, keeps decisions out of DMs.", ["chat channel"]],
    ["email", "Email", "Reads its mailbox like a person: verification codes, OTPs, replies with threading.", ["mailbox", "browser"]],
    ["review", "Code review", "Reviews peers' pull requests on its own computer, marks comments blocking or nit.", []],
    ["playwright-e2e", "Playwright e2e", "Writes and runs end-to-end acceptance tests from acceptance criteria.", ["browser"]],
    ["planning", "Planning", "Breaks orders into projects and tasks, asks clarifying questions first.", []],
    ["reporting", "Reporting", "Writes the daily and weekly digest: shipped, in progress, blocked, cost.", []],
    ["read-docs", "Read docs", "Finds and reads documentation before guessing.", ["browser"]],
    ["research", "Research", "Compares options and sources, ends with a recommendation.", ["browser"]],
    ["backend", "Backend development", "APIs, services, data access, tests for server code.", []],
    ["frontend", "Frontend development", "Screens, components and state, tested in a real browser.", ["browser"]],
    ["fullstack", "Fullstack development", "Features end to end, from schema to screen.", ["browser"]],
    ["database", "Database", "Schemas, migrations, indexes and query plans.", []],
    ["devops", "DevOps", "CI, deploys and per-PR preview environments.", ["docker-in-sandbox"]],
    ["design", "Design", "Layouts, flows and design-system usage.", ["browser"]],
    ["translation", "Translation", "Translates messages and documents, keeps the original tone.", []],
    ["calendar", "Calendar", "Schedules meetings and reminders for the team.", []],
];

//-- initial required skills per role; platform admins change them in Role defaults
export const ROLE_REQUIRED: Record<Role, string[]> = {
    [Role.SECRETARY]: ["team-chat", "email", "planning"],
    [Role.PROJECT_MANAGER]: ["team-chat", "email", "review", "playwright-e2e"],
    [Role.ENGINEER]: ["team-chat", "email", "review"],
};

export const ROLE_DEFAULTS: Record<Role, string[]> = {
    [Role.SECRETARY]: ["reporting"],
    [Role.PROJECT_MANAGER]: ["read-docs"],
    [Role.ENGINEER]: ["backend"],
};

export const firstInstructions = (skillId: string, displayName: string, description: string) =>
    `# ${skillId}\n\n${displayName}. ${description}\n\n## When blocked\nAsk the project manager one clear question in the project channel.\n`;
