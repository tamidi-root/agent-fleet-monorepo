import { randomBytes } from "node:crypto";

import { expect, test } from "@playwright/test";

import { API_URL, CONSOLE_URL } from "../playwright.config";
import { completeSetup, consoleApi, hostSession, registerComputer, signInWithNewCompany } from "../support/helpers.mjs";

//-- design/connectors-plan.md §4: connectors are the owner's approval; the platform offers each agent exactly the ones
//-- its role and projects allow, and only reports connections, never credentials. Content is opaque here.
const owner = `conn-${Date.now()}@example.com`;
const DOMAIN = "zoho.com";
const envelope = (label: string) => ({ v: 1, wraps: [{ to: "tenant", enc: "e", key: label }], nonce: "n", body: Buffer.from(label).toString("base64url"), by: "tenant", sig: "s" });
const ref = () => randomBytes(16).toString("base64url");

type Agent = { id: string; token: string };
const asAgent = async (agent: Agent, method: string, path: string, body?: unknown) => {
    const response = await fetch(`${API_URL}${path}`, { method, headers: { "content-type": "application/json", authorization: `Bearer ${agent.token}` }, ...(body !== undefined && { body: JSON.stringify(body) }) });
    const text = await response.text();
    return { status: response.status, body: text ? JSON.parse(text) : undefined };
};
const offered = async (agent: Agent) => (await asAgent(agent, "GET", "/agent-runtime/connectors")).body.connectors as { id: string; access: string; projects: { projectId: string }[]; connection?: string }[];

test.describe.serial("connectors", () => {
    let headers: Record<string, string>;
    let secretary: Agent;
    let pm: Agent;
    let engineer: Agent;
    let elsewhere: Agent;
    let projectId: string;
    let jira: { id: string };

    const api = async (method: string, path: string, body?: unknown) => {
        const response = await fetch(`${API_URL}${path}`, { method, headers, ...(body !== undefined && { body: JSON.stringify(body) }) });
        const text = await response.text();
        return { status: response.status, body: text ? JSON.parse(text) : undefined };
    };

    test("a company with a secretary, a PM and two engineers on different projects", async ({ page }) => {
        //-- four computers and four hires
        test.setTimeout(120_000);
        await signInWithNewCompany(page, CONSOLE_URL, { email: owner, company: "Conn Co", domain: DOMAIN });
        await completeSetup(API_URL, owner, { computer: false });
        headers = (await consoleApi(API_URL, owner)).headers;
        const hire = async (name: string, role: string) => {
            const computerId = await registerComputer(API_URL, owner, `${name.toLowerCase()}-box`);
            const created = (await api("POST", "/agent", { name, role, skills: [], email: `${name.toLowerCase()}@${DOMAIN}` })).body;
            expect((await api("PUT", `/agent/${created.id}/computer`, { computerId })).status).toBe(200);
            const host = await hostSession(API_URL, computerId);
            const session = await (await fetch(`${API_URL}/host/agents/${created.id}/session`, { method: "POST", headers: { authorization: `Bearer ${host.accessToken}` } })).json();
            return { id: created.id as string, token: session.token as string };
        };
        secretary = await hire("Sara", "SECRETARY");
        pm = await hire("Lan", "PROJECT_MANAGER");
        engineer = await hire("Minh", "ENGINEER");
        elsewhere = await hire("Tu", "ENGINEER");
        projectId = (await api("POST", "/project", { name: "Checkout", pmId: pm.id, engineerIds: [engineer.id] })).body.id;
        await api("POST", "/project", { name: "Billing", engineerIds: [elsewhere.id] });
    });

    test("the owner adds a connector: an approval, offered to no one until a project uses it", async () => {
        const before = (await asAgent(engineer, "GET", "/agent-runtime/config")).body.connectorsVersion;
        const created = await api("POST", "/connector", {
            ref: ref(), name: "Jira", catalogId: "mcp-remote", scope: "PROJECTS", auth: "PER_AGENT",
            secretaryAccess: "NONE", pmAccess: "READ", engineerAccess: "READ_WRITE", details: envelope("https://jira.example.com/mcp"),
        });
        expect(created.body).toMatchObject({ name: "Jira", kind: "MCP", status: "ACTIVE", projectIds: [], allowed: 0, connected: 0, hasSecret: false });
        jira = created.body;
        expect((await api("POST", "/connector", { ref: ref(), name: "X", catalogId: "nope", scope: "PROJECTS", auth: "PER_AGENT", secretaryAccess: "NONE", pmAccess: "NONE", engineerAccess: "NONE", details: envelope("x") })).status).toBe(422);
        expect((await api("POST", "/connector", { ref: ref(), name: "S", catalogId: "mcp-remote", scope: "PROJECTS", auth: "SHARED", secretaryAccess: "NONE", pmAccess: "READ", engineerAccess: "READ", details: envelope("x") })).status).toBe(422);
        for (const agent of [secretary, pm, engineer, elsewhere]) expect(await offered(agent)).toEqual([]);
        expect((await asAgent(engineer, "GET", "/agent-runtime/config")).body.connectorsVersion).toBe(before);
    });

    test("assigned to a project: its PM (read) and engineer (read-write), not the secretary or another project's engineer", async () => {
        const detail = await api("POST", `/project/${projectId}/connector`, { connectorId: jira.id, settings: envelope("project JIRA-KEY") });
        expect(detail.body.connectors).toEqual([expect.objectContaining({ connectorId: jira.id, name: "Jira", kind: "MCP", status: "ACTIVE" })]);
        expect((await api("POST", `/project/${projectId}/connector`, { connectorId: jira.id })).status).toBe(422);

        expect(await offered(pm)).toEqual([expect.objectContaining({ id: jira.id, access: "READ", projects: [expect.objectContaining({ projectId })] })]);
        expect(await offered(engineer)).toEqual([expect.objectContaining({ id: jira.id, access: "READ_WRITE" })]);
        expect(await offered(secretary)).toEqual([]);
        expect(await offered(elsewhere)).toEqual([]);
        expect((await api("GET", "/connector")).body.connectors[0]).toMatchObject({ projectIds: [projectId], allowed: 2, connected: 0 });
    });

    test("agents report their connection; the platform shows who is connected, never a credential", async () => {
        expect((await asAgent(engineer, "PUT", `/agent-runtime/connections/${jira.id}`, { status: "CONNECTED" })).status).toBe(200);
        expect((await asAgent(pm, "PUT", `/agent-runtime/connections/${jira.id}`, { status: "FAILED", error: "auth" })).status).toBe(200);
        expect((await asAgent(elsewhere, "PUT", `/agent-runtime/connections/${jira.id}`, { status: "CONNECTED" })).status).toBe(403);
        expect(await offered(engineer)).toEqual([expect.objectContaining({ connection: "CONNECTED" })]);
        const connections = (await api("GET", `/connector/${jira.id}/connections`)).body.connections;
        expect(connections).toEqual(
            expect.arrayContaining([
                expect.objectContaining({ agentName: "Minh", role: "ENGINEER", status: "CONNECTED", connectedAt: expect.any(Number) }),
                expect.objectContaining({ agentName: "Lan", status: "FAILED", error: "auth" }),
            ]),
        );
        expect(connections).toHaveLength(2);
        expect((await api("GET", "/connector")).body.connectors[0]).toMatchObject({ allowed: 2, connected: 1 });
    });

    test("pausing takes it out of every agent's config; resuming brings it back", async () => {
        const before = (await asAgent(engineer, "GET", "/agent-runtime/config")).body.connectorsVersion;
        expect((await api("PUT", `/connector/${jira.id}`, { status: "PAUSED" })).body).toMatchObject({ status: "PAUSED", allowed: 0 });
        expect(await offered(engineer)).toEqual([]);
        expect((await asAgent(engineer, "GET", "/agent-runtime/config")).body.connectorsVersion).not.toBe(before);
        expect((await api("PUT", `/connector/${jira.id}`, { status: "ACTIVE" })).body).toMatchObject({ status: "ACTIVE", allowed: 2 });
        expect(await offered(engineer)).toHaveLength(1);
        expect((await api("PUT", `/connector/${jira.id}`, { status: "REMOVED" })).status).toBe(422);
    });

    test("company-wide connectors reach every allowed role; a shared credential is offered with them", async () => {
        const notion = (await api("POST", "/connector", {
            ref: ref(), name: "Tamidi Notion", catalogId: "notion", scope: "COMPANY", auth: "SHARED",
            secretaryAccess: "READ_WRITE", pmAccess: "READ_WRITE", engineerAccess: "NONE", details: envelope("workspace"), secret: envelope("ntn_…"),
        })).body;
        expect(notion).toMatchObject({ kind: "NOTION", scope: "COMPANY", hasSecret: true, allowed: 2 });
        expect((await offered(secretary)).map((item) => item.id)).toEqual([notion.id]);
        expect((await offered(pm)).find((item) => item.id === notion.id)).toMatchObject({ secret: expect.any(Object), projects: [], guidance: expect.stringContaining("Notion") });
        expect((await offered(engineer)).map((item) => item.id)).toEqual([jira.id]);
    });

    test("Slack and Lark aren't company connectors: each agent has its own app", async () => {
        for (const catalogId of ["slack", "lark"]) {
            const created = await api("POST", "/connector", {
                ref: ref(), name: catalogId, catalogId, scope: "COMPANY", auth: "SHARED",
                secretaryAccess: "READ_WRITE", pmAccess: "READ_WRITE", engineerAccess: "NONE", details: envelope("workspace"), secret: envelope("token"),
            });
            expect(created.status).toBe(422);
        }
    });

    test("an MCP connector without a URL: the agents install the server themselves, as the notes say", async () => {
        const linear = (await api("POST", "/connector", {
            ref: ref(), name: "Linear", catalogId: "mcp-remote", scope: "COMPANY", auth: "PER_AGENT",
            secretaryAccess: "READ", pmAccess: "READ", engineerAccess: "READ_WRITE", details: envelope("npx -y @acme/linear-mcp"),
        })).body;
        expect(linear).toMatchObject({ kind: "MCP", allowed: 4 });
        expect((await offered(engineer)).find((item) => item.id === linear.id)).toMatchObject({ guidance: expect.stringContaining("installed in your own environment") });
        expect((await api("DELETE", `/connector/${linear.id}`)).status).toBe(200);
    });

    test("removing a connector takes it off projects and agents; connections show as revoked", async () => {
        expect((await api("DELETE", `/connector/${jira.id}`)).body).toMatchObject({ status: "REMOVED" });
        expect(await offered(engineer)).toEqual([]);
        expect((await api("GET", `/project/${projectId}`)).body.connectors).toEqual([]);
        expect((await api("GET", "/connector")).body.connectors.map((item: { name: string }) => item.name)).toEqual(["Tamidi Notion"]);
        expect((await api("GET", `/connector/${jira.id}/connections`)).status).toBe(404);
    });
});
