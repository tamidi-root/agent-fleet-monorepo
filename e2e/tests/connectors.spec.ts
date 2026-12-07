import { randomBytes } from "node:crypto";

import { expect, test } from "@playwright/test";

import { API_URL, CONSOLE_URL } from "../playwright.config";
import { completeSetup, consoleApi, hostSession, registerComputer, signInWithNewCompany } from "../support/helpers.mjs";

//-- docs/connector-sign-in-plan.md: connectors are the tenant owner's approval and sign-in, kept by the secretary; the
//-- platform offers each agent exactly the ones its role and projects allow, and holds only sealed tokens. Content is
//-- opaque here.
const owner = `conn-${Date.now()}@example.com`;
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
    let jira: { id: string; ref: string };

    const api = async (method: string, path: string, body?: unknown) => {
        const response = await fetch(`${API_URL}${path}`, { method, headers, ...(body !== undefined && { body: JSON.stringify(body) }) });
        const text = await response.text();
        return { status: response.status, body: text ? JSON.parse(text) : undefined };
    };

    test("a company with a secretary, a PM and two engineers on different projects", async ({ page }) => {
        //-- four computers and four hires
        test.setTimeout(120_000);
        await signInWithNewCompany(page, CONSOLE_URL, { email: owner, company: "Conn Co" });
        await completeSetup(API_URL, owner, { computer: false });
        headers = (await consoleApi(API_URL, owner)).headers;
        const hire = async (name: string, role: string) => {
            const computerId = await registerComputer(API_URL, owner, `${name.toLowerCase()}-box`);
            const created = (await api("POST", "/agent", { name, role, skills: [] })).body;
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

    test("the owner adds a connector: an approval the secretary keeps, offered to no agent until a project uses it", async () => {
        const before = (await asAgent(engineer, "GET", "/agent-runtime/config")).body.connectorsVersion;
        const created = await api("POST", "/connector", {
            ref: ref(), name: "Jira", catalogId: "atlassian", scope: "PROJECTS", auth: "SHARED",
            secretaryAccess: "NONE", pmAccess: "READ", engineerAccess: "READ_WRITE", details: envelope("https://acme.atlassian.net"),
        });
        expect(created.body).toMatchObject({ name: "Jira", kind: "ATLASSIAN", status: "ACTIVE", signInState: "NOT_SIGNED_IN", projectIds: [], allowed: 0, connected: 0, hasSecret: false });
        jira = created.body;
        //-- only curated connectors, each with its catalog entry's sign-in
        for (const catalogId of ["nope", "mcp-remote"]) {
            expect((await api("POST", "/connector", { ref: ref(), name: "X", catalogId, scope: "PROJECTS", auth: "SHARED", secretaryAccess: "NONE", pmAccess: "NONE", engineerAccess: "NONE", details: envelope("x") })).status).toBe(422);
        }
        expect((await api("POST", "/connector", { ref: ref(), name: "S", catalogId: "atlassian", scope: "PROJECTS", auth: "PER_AGENT", secretaryAccess: "NONE", pmAccess: "READ", engineerAccess: "READ", details: envelope("x") })).status).toBe(422);
        //-- the secretary keeps its sign-in without using it; no agent is offered it yet
        expect(await offered(secretary)).toEqual([expect.objectContaining({ id: jira.id, access: "NONE", keeper: true, readers: [] })]);
        for (const agent of [pm, engineer, elsewhere]) expect(await offered(agent)).toEqual([]);
        expect((await asAgent(engineer, "GET", "/agent-runtime/config")).body.connectorsVersion).toBe(before);
    });

    test("assigned to a project: its PM (read) and engineer (read-write), not another project's engineer; the pick stays sealed", async () => {
        const detail = await api("POST", `/project/${projectId}/connector`, { connectorId: jira.id, settings: envelope("picks: CHK") });
        expect(detail.body.connectors).toEqual([expect.objectContaining({ connectorId: jira.id, name: "Jira", kind: "ATLASSIAN", status: "ACTIVE" })]);
        expect((await api("POST", `/project/${projectId}/connector`, { connectorId: jira.id })).status).toBe(422);

        expect(await offered(pm)).toEqual([expect.objectContaining({ id: jira.id, access: "READ", projects: [expect.objectContaining({ projectId, settings: expect.any(Object) })] })]);
        expect(await offered(engineer)).toEqual([expect.objectContaining({ id: jira.id, access: "READ_WRITE", pickers: expect.any(Array) })]);
        expect(await offered(elsewhere)).toEqual([]);
        const kept = (await offered(secretary))[0] as unknown as { readers: string[] };
        expect([...kept.readers].sort()).toEqual([pm.id, engineer.id].sort());
        //-- the keeper's parts are the secretary's alone
        for (const key of ["keeper", "readers", "refresh", "client", "signIn"]) expect((await offered(engineer))[0]).not.toHaveProperty(key);
        expect((await api("GET", "/connector")).body.connectors[0]).toMatchObject({ projectIds: [projectId], allowed: 2, connected: 0 });
    });

    test("signing in: the console asks the secretary, which saves the token; the agents get it, a stale save is refused", async () => {
        const requestRef = ref();
        const asked = await api("POST", `/connector/${jira.id}/requests`, { kind: "EXCHANGE", requestRef, input: envelope("code + verifier") });
        expect(asked.body).toMatchObject({ kind: "EXCHANGE", status: "PENDING", requestRef });
        expect((await api("GET", "/connector")).body.connectors[0]).toMatchObject({ signInState: "WAITING" });
        //-- only the secretary sees and answers requests
        expect((await asAgent(pm, "GET", "/agent-runtime/connector-requests")).status).toBe(403);
        const pending = (await asAgent(secretary, "GET", "/agent-runtime/connector-requests")).body.requests;
        expect(pending).toEqual([expect.objectContaining({ id: asked.body.id, kind: "EXCHANGE", connectorRef: jira.ref, input: expect.any(Object) })]);

        const now = Date.now();
        const saved = await asAgent(secretary, "PUT", `/agent-runtime/connectors/${jira.id}/token`, { version: 0, secret: envelope("access token"), refresh: envelope("refresh token"), issuedAt: now, expiresAt: now + 3_600_000 });
        expect(saved.body).toEqual({ version: 1 });
        expect((await asAgent(secretary, "PUT", `/agent-runtime/connectors/${jira.id}/token`, { version: 0, secret: envelope("late") })).status).toBe(409);
        expect((await asAgent(secretary, "PUT", `/agent-runtime/connector-requests/${asked.body.id}`, { status: "DONE" })).status).toBe(200);
        expect((await api("GET", `/connector/${jira.id}/requests/${asked.body.id}`)).body).toMatchObject({ status: "DONE" });

        expect((await api("GET", "/connector")).body.connectors[0]).toMatchObject({ signInState: "SIGNED_IN", hasSecret: true });
        expect((await offered(pm))[0]).toMatchObject({ signInState: "SIGNED_IN", tokenVersion: 1, secret: expect.any(Object) });
        expect((await offered(pm))[0]).not.toHaveProperty("refresh");

        //-- a project's pick: the secretary lists what can be picked, sealed for the tenant key
        const listed = await api("POST", `/connector/${jira.id}/requests`, { kind: "LIST", requestRef: ref(), pickerKey: "jiraProjects" });
        expect(listed.body).toMatchObject({ kind: "LIST", status: "PENDING", pickerKey: "jiraProjects" });
        expect((await api("POST", `/connector/${jira.id}/requests`, { kind: "LIST", requestRef: ref(), pickerKey: "repositories" })).status).toBe(422);
        expect((await asAgent(secretary, "PUT", `/agent-runtime/connector-requests/${listed.body.id}`, { status: "DONE", output: envelope("CHK, OPS") })).status).toBe(200);
        expect((await api("GET", `/connector/${jira.id}/requests/${listed.body.id}`)).body).toMatchObject({ status: "DONE", output: expect.any(Object) });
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
        expect(await offered(secretary)).toEqual([]);
        expect((await asAgent(engineer, "GET", "/agent-runtime/config")).body.connectorsVersion).not.toBe(before);
        expect((await api("PUT", `/connector/${jira.id}`, { status: "ACTIVE" })).body).toMatchObject({ status: "ACTIVE", allowed: 2 });
        expect(await offered(engineer)).toHaveLength(1);
        expect((await api("PUT", `/connector/${jira.id}`, { status: "REMOVED" })).status).toBe(422);
    });

    test("a code host: the tenant owner's own app; the PM gets the token, the engineer git only", async () => {
        expect((await api("POST", "/connector", {
            ref: ref(), name: "GitHub", catalogId: "github", scope: "PROJECTS", auth: "SHARED",
            secretaryAccess: "NONE", pmAccess: "READ_WRITE", engineerAccess: "GIT", details: envelope("acme"),
        })).status).toBe(422);
        const github = (await api("POST", "/connector", {
            ref: ref(), name: "GitHub", catalogId: "github", scope: "PROJECTS", auth: "SHARED",
            secretaryAccess: "NONE", pmAccess: "READ_WRITE", engineerAccess: "GIT", details: envelope("acme"), client: envelope("client id + secret"),
        })).body;
        expect(github).toMatchObject({ kind: "GITHUB", signInState: "NOT_SIGNED_IN", client: expect.any(Object) });
        await api("POST", `/project/${projectId}/connector`, { connectorId: github.id, settings: envelope("picks: acme/shop") });
        const now = Date.now();
        expect((await asAgent(secretary, "PUT", `/agent-runtime/connectors/${github.id}/token`, { version: 0, secret: envelope("token"), issuedAt: now, expiresAt: now + 28_800_000 })).status).toBe(200);
        expect((await offered(pm)).find((item) => item.id === github.id)).toMatchObject({ access: "READ_WRITE", secret: expect.any(Object), skills: ["release-watch-github"] });
        const forEngineer = (await offered(engineer)).find((item) => item.id === github.id);
        expect(forEngineer).toMatchObject({ access: "GIT" });
        expect(forEngineer).not.toHaveProperty("secret");
        const kept = (await offered(secretary)).find((item) => item.id === github.id) as unknown as { readers: string[]; client: unknown };
        expect(kept.readers).toEqual([pm.id]);
        expect(kept.client).toEqual(expect.any(Object));
        expect((await api("DELETE", `/connector/${github.id}`)).status).toBe(200);
    });

    test("Slack and Lark aren't company connectors: each agent has its own app", async () => {
        for (const catalogId of ["slack", "lark"]) {
            const created = await api("POST", "/connector", {
                ref: ref(), name: catalogId, catalogId, scope: "COMPANY", auth: "SHARED",
                secretaryAccess: "READ_WRITE", pmAccess: "READ_WRITE", engineerAccess: "NONE", details: envelope("workspace"),
            });
            expect(created.status).toBe(422);
        }
    });

    test("removing a connector takes it off projects and agents; connections show as revoked", async () => {
        expect((await api("DELETE", `/connector/${jira.id}`)).body).toMatchObject({ status: "REMOVED" });
        expect(await offered(engineer)).toEqual([]);
        expect((await api("GET", `/project/${projectId}`)).body.connectors).toEqual([]);
        expect((await api("GET", "/connector")).body.connectors).toEqual([]);
        expect((await api("GET", `/connector/${jira.id}/connections`)).status).toBe(404);
    });
});
