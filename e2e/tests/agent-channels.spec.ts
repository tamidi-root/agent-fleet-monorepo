import { randomBytes } from "node:crypto";

import { expect, test } from "@playwright/test";

import { API_URL, CONSOLE_URL } from "../playwright.config";
import { completeSetup, consoleApi, hostSession, registerComputer, signInConsole, signInWithNewCompany } from "../support/helpers.mjs";

//-- design/chat-socket-plan.md §9: each agent is its own Slack and Lark app. The tenant owner adds them on the agent's
//-- Communication tab, each for all the agent's projects or some; the agent's computer gets them sealed, listens and
//-- reports how the connection is. The platform never reads a credential or a message. Content is opaque here.
const owner = `channels-${Date.now()}@example.com`;
const DOMAIN = "gmx.com";
const envelope = (label: string) => ({ v: 1, wraps: [{ to: "tenant", enc: "e", key: label }], nonce: randomBytes(8).toString("base64url"), body: Buffer.from(label).toString("base64url"), by: "tenant", sig: "s" });
const ref = () => randomBytes(16).toString("base64url");

type Agent = { id: string; token: string };
type Channel = { id: string; ref: string; provider: string; scope: string; projectIds: string[]; status: string; connectedAt?: number; error?: string; handle?: string; workspace?: string; secret?: unknown };
const asAgent = async (agent: Agent, method: string, path: string, body?: unknown) => {
    const response = await fetch(`${API_URL}${path}`, { method, headers: { "content-type": "application/json", authorization: `Bearer ${agent.token}` }, ...(body !== undefined && { body: JSON.stringify(body) }) });
    const text = await response.text();
    return { status: response.status, body: text ? JSON.parse(text) : undefined };
};
const runtimeChannels = async (agent: Agent) => (await asAgent(agent, "GET", "/agent-runtime/channels")).body.channels as Channel[];
const channelsVersion = async (agent: Agent) => (await asAgent(agent, "GET", "/agent-runtime/config")).body.channelsVersion as string;

test.describe.serial("an agent's own chat apps", () => {
    let headers: Record<string, string>;
    let pm: Agent;
    let engineer: Agent;
    let projectA: string;
    let projectB: string;
    let elsewhere: string;
    let slack: Channel;
    let lark: Channel;

    const api = async (method: string, path: string, body?: unknown) => {
        const response = await fetch(`${API_URL}${path}`, { method, headers, ...(body !== undefined && { body: JSON.stringify(body) }) });
        const text = await response.text();
        return { status: response.status, body: text ? JSON.parse(text) : undefined };
    };

    test("a PM on two projects, an engineer on another", async ({ page }) => {
        test.setTimeout(120_000);
        await signInWithNewCompany(page, CONSOLE_URL, { email: owner, company: "Channels Co", domain: DOMAIN });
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
        pm = await hire("Steve", "PROJECT_MANAGER");
        engineer = await hire("Minh", "ENGINEER");
        projectA = (await api("POST", "/project", { name: "Org one site", pmId: pm.id, engineerIds: [] })).body.id;
        projectB = (await api("POST", "/project", { name: "Org two app", pmId: pm.id, engineerIds: [] })).body.id;
        elsewhere = (await api("POST", "/project", { name: "Billing", engineerIds: [engineer.id] })).body.id;
    });

    test("the owner adds a Slack app for one of the agent's projects, and a Lark app for all of them", async () => {
        const before = await channelsVersion(pm);
        const created = await api("POST", `/agent/${pm.id}/channels`, { ref: ref(), provider: "SLACK", scope: "PROJECTS", projectIds: [projectA], secret: envelope("xoxb + xapp") });
        expect(created.status).toBe(200);
        slack = created.body;
        expect(slack).toMatchObject({ provider: "SLACK", scope: "PROJECTS", projectIds: [projectA], status: "PENDING", secret: expect.objectContaining({ v: 1 }) });
        lark = (await api("POST", `/agent/${pm.id}/channels`, { ref: ref(), provider: "LARK", scope: "ALL_PROJECTS", secret: envelope("cli_ + secret") })).body;
        expect(lark).toMatchObject({ provider: "LARK", scope: "ALL_PROJECTS", projectIds: [], status: "PENDING" });

        expect((await api("GET", `/agent/${pm.id}/channels`)).body.channels.map((channel: Channel) => channel.id)).toEqual([slack.id, lark.id]);
        expect(await channelsVersion(pm)).not.toBe(before);
    });

    test("only the agent's own projects, a fresh ref, and some project when not all of them", async () => {
        const add = (body: Record<string, unknown>) => api("POST", `/agent/${pm.id}/channels`, { ref: ref(), provider: "SLACK", scope: "PROJECTS", secret: envelope("x"), ...body });
        expect((await add({ projectIds: [elsewhere] })).status).toBe(422);
        expect((await add({ projectIds: [] })).status).toBe(422);
        expect((await add({ projectIds: [projectA], ref: slack.ref })).status).toBe(422);
        expect((await add({ projectIds: [projectA], ref: "short" })).status).toBe(422);
    });

    test("the agent's computer gets its own apps only, sealed, and reports how each connects", async () => {
        expect((await runtimeChannels(pm)).map((channel) => channel.id)).toEqual([slack.id, lark.id]);
        expect((await runtimeChannels(pm))[0].secret).toMatchObject({ v: 1 });
        expect(await runtimeChannels(engineer)).toEqual([]);

        expect((await asAgent(pm, "PUT", `/agent-runtime/channels/${slack.id}`, { status: "CONNECTED", handle: "Steve", workspace: "Org One" })).status).toBe(200);
        expect((await asAgent(pm, "PUT", `/agent-runtime/channels/${lark.id}`, { status: "FAILED", error: "auth" })).status).toBe(200);
        //-- another agent can't report on it
        expect((await asAgent(engineer, "PUT", `/agent-runtime/channels/${slack.id}`, { status: "FAILED", error: "auth" })).status).toBe(404);

        const [shownSlack, shownLark] = (await api("GET", `/agent/${pm.id}/channels`)).body.channels as Channel[];
        expect(shownSlack).toMatchObject({ status: "CONNECTED", connectedAt: expect.any(Number), handle: "Steve", workspace: "Org One" });
        expect(shownSlack.error).toBeUndefined();
        expect(shownLark).toMatchObject({ status: "FAILED", error: "auth" });
    });

    test("the Communication tab shows the agent's apps", async ({ page }) => {
        await signInConsole(page, CONSOLE_URL, owner);
        await page.goto(`${CONSOLE_URL}/team/${pm.id}`);
        await page.getByRole("tab", { name: /Communication/ }).click();
        await expect(page.getByText("Org One")).toBeVisible();
        await expect(page.getByText("Org one site")).toBeVisible();
    });

    test("the owner changes an app's projects; new credentials make the computer connect again", async () => {
        const before = await channelsVersion(pm);
        const widened = await api("PUT", `/agent/${pm.id}/channels/${slack.id}`, { scope: "PROJECTS", projectIds: [projectA, projectB] });
        expect(widened.body).toMatchObject({ projectIds: [projectA, projectB], status: "CONNECTED", handle: "Steve" });
        expect((await api("PUT", `/agent/${pm.id}/channels/${slack.id}`, { projectIds: [elsewhere] })).status).toBe(422);
        expect(await channelsVersion(pm)).not.toBe(before);

        const replaced = await api("PUT", `/agent/${pm.id}/channels/${slack.id}`, { secret: envelope("new tokens") });
        expect(replaced.body).toMatchObject({ status: "PENDING" });
        expect(replaced.body.handle).toBeUndefined();
        expect(replaced.body.connectedAt).toBeUndefined();
    });

    test("removed: gone from the agent's page and its computer", async () => {
        const removed = await api("DELETE", `/agent/${pm.id}/channels/${lark.id}`);
        expect(removed.body.channels.map((channel: Channel) => channel.id)).toEqual([slack.id]);
        expect((await runtimeChannels(pm)).map((channel) => channel.id)).toEqual([slack.id]);
        expect((await api("DELETE", `/agent/${pm.id}/channels/${lark.id}`)).status).toBe(404);
        expect((await asAgent(pm, "PUT", `/agent-runtime/channels/${lark.id}`, { status: "CONNECTED" })).status).toBe(404);
    });
});
