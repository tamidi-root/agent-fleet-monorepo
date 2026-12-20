//-- The console without a backend: the API answers from this file, so a layout test needs no database, agents or
//-- login. Every call the console makes to the API is answered; one that is not listed gets an empty object.
import type { Page, Request } from "@playwright/test";

export const API_URL = "http://localhost:4000";
export const TENANT_ID = "6b1b7f73a8007ef8097df127";
const FINGERPRINT = "f".repeat(64);

const overview = (keyFingerprint?: string) => ({
    id: TENANT_ID,
    keyFingerprint,
    name: "Acme Robotics",
    ownerEmail: "owner@acme.test",
    createdAt: Date.now(),
    agents: 3,
    agentsReady: 3,
    working: 1,
    sleeping: 2,
    noComputer: 0,
    computers: 3,
    computerKinds: 1,
    projects: 2,
    attention: 2,
    attentionUnread: 1,
    spendCents: 1250,
    capCents: 10000,
    setup: { email: true, aiProviders: true, memory: true },
    focus: { secretary: true, projectManager: true, project: true, equipped: true, aiProviders: true, memory: true, ready: false },
    attentionByProject: [],
    connectorsNeedSignIn: 0,
});

const keyInfo = (passkey?: boolean) => ({
    fingerprint: FINGERPRINT,
    encryptionPublicKey: "e".repeat(64),
    signingPublicKey: "s".repeat(64),
    lockers: [
        { kind: "RECOVERY_CODE", salt: "AAAA", nonce: "AAAA", sealed: "AAAA" },
        ...(passkey ? [{ kind: "PASSKEY", salt: "AAAA", nonce: "AAAA", sealed: "AAAA", credentialId: "AAAA" }] : []),
    ],
});

interface MockOptions {
    //-- the key also has a passkey locker (the Unlock screen then offers "Unlock with passkey")
    passkey?: boolean;
    //-- a project the owner can open in Focus Mode (/focus/<id>) with an empty team chat
    project?: { id: string; name: string; members?: unknown[]; keys?: unknown[] };
    keyFingerprint?: string | null;
    //-- the connectors list (/connector) and the overview's count of lost sign-ins
    connectors?: unknown[];
    connectorsNeedSignIn?: number;
    //-- the hire catalog's skills and each role's platform skills (/agent-catalog), and agents' details (/agent/:id)
    catalogSkills?: unknown[];
    roleSkills?: Record<string, string[]>;
    agents?: Record<string, unknown>;
    //-- the 1:1 chat with an agent (/agent/:id/chat): an empty history and the keys of the agent on it
    agentChat?: { id: string; keys: unknown[] };
}

const answer = (request: Request, keyFingerprint: string | undefined, options: MockOptions): unknown => {
    const { pathname } = new URL(request.url());
    if (options.agentChat && pathname === `/agent/${options.agentChat.id}/chat/read`) return { agents: [] };
    if (request.method() !== "GET") return {};
    if (pathname === "/tenant/current") return { ...overview(keyFingerprint), connectorsNeedSignIn: options.connectorsNeedSignIn ?? 0 };
    if (pathname === "/tenant/key") return { key: keyInfo(options.passkey) };
    if (pathname === "/user/current") {
        return {
            user: { id: "u1", email: "owner@acme.test", displayName: "Root Owner", avatar: "", selectedLocale: "en" },
            companies: [{ id: TENANT_ID, name: "Acme Robotics", role: "OWNER", agentCount: 3 }],
        };
    }
    if (pathname === "/company-settings") {
        return {
            computers: { computers: [] },
            ai: { providers: [], capCents: 10000, agentBudgetCents: 2000, warnAtPct: 80, spentCents: 1250 },
            memory: { status: "NOT_SET", connectAvailable: false, platformRegion: "us-east-1", embedding: { source: "LOCAL", model: "local", dim: 384 } },
        };
    }
    if (pathname === "/company-settings/computers") return { computers: [] };
    if (pathname === "/project-agents" || pathname === "/agent") return { agents: [] };
    if (options.project && pathname === `/project/${options.project.id}/team-chat`) return { messages: [], hasMore: false, members: options.project.members ?? [], keys: options.project.keys ?? [] };
    if (pathname.startsWith("/project")) {
        const { id, name } = options.project ?? {};
        return { projects: id ? [{ id, name, codeHosts: [], status: "ACTIVE", engineers: [], createdAt: Date.now() }] : [] };
    }
    if (pathname === "/computer-keys" || pathname === "/agent-computers") return { computers: [] };
    if (pathname === "/connector") return { connectors: options.connectors ?? [] };
    if (pathname === "/chat/unread") return { agents: [] };
    if (pathname === "/activity/attention") return { items: [] };
    if (pathname === "/billing/bills") return { bills: [], total: 0, page: 1 };
    if (pathname === "/knowledge") {
        const max = 10 * 1024 * 1024;
        return { company: [], projects: [], keys: [], limits: { KNOWLEDGE_PDF_MAX_BYTES: max, KNOWLEDGE_IMAGE_MAX_BYTES: max, KNOWLEDGE_TEXT_MAX_BYTES: max, KNOWLEDGE_XLSX_MAX_BYTES: max } };
    }
    if (pathname === "/agent-catalog") {
        const roles = ["SECRETARY", "PROJECT_MANAGER", "ENGINEER"].map((role) => ({ role, required: options.roleSkills?.[role] ?? [] }));
        return { skills: options.catalogSkills ?? [], roles, budgetCents: 2000, hasSecretary: false, agentCount: 0, maxAgents: 10, setup: overview().setup };
    }
    if (options.agentChat && pathname === `/agent/${options.agentChat.id}/chat`) return { messages: [], hasMore: false, keys: options.agentChat.keys };
    const agent = /^\/agent\/([^/]+)$/.exec(pathname);
    if (agent && options.agents?.[agent[1]]) return options.agents[agent[1]];
    return {};
};

//-- the owner signed in to a company whose key this device has not unlocked yet; `keyFingerprint: undefined` is a company without a key
export const mockConsole = async (page: Page, options: MockOptions = {}) => {
    const keyFingerprint = options.keyFingerprint === null ? undefined : (options.keyFingerprint ?? FINGERPRINT);
    const unmocked: string[] = [];
    await page.addInitScript(
        ({ tenantId }) => {
            localStorage.setItem("af.console.session", JSON.stringify({ token: "mock", refreshToken: "mock", expiration: Date.now() + 12 * 3600 * 1000 }));
            localStorage.setItem("af.tenant", tenantId);
        },
        { tenantId: TENANT_ID },
    );
    await page.route(`${API_URL}/**`, async (route) => {
        const request = route.request();
        const headers = { "access-control-allow-origin": request.headers().origin || "*", "access-control-allow-headers": "*", "access-control-allow-methods": "*" };
        if (request.method() === "OPTIONS") return route.fulfill({ status: 204, headers });
        const body = answer(request, keyFingerprint, options);
        if (JSON.stringify(body) === "{}") unmocked.push(`${request.method()} ${new URL(request.url()).pathname}`);
        await route.fulfill({ status: 200, headers, contentType: "application/json", body: JSON.stringify(body) });
    });
    return { unmocked };
};

//-- this device holds the company key (a fake one: the mocked answers need no decryption), so pages open unlocked
export const keepCompanyKey = async (page: Page) => {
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
