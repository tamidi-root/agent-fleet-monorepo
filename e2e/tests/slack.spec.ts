import { randomBytes } from "node:crypto";

import { expect, test } from "@playwright/test";

import { API_URL, CONSOLE_URL } from "../playwright.config";
import { completeSetup, consoleApi, hostSession, registerComputer, signInWithNewCompany } from "../support/helpers.mjs";

//-- design/connectors-plan.md §6.3: Slack messages reach agents over the company app's Socket Mode. Whichever listening
//-- agent receives an event passes it on; the platform routes it (a direct message, a mention, a thread the agent posted
//-- in), takes it once, and keeps it out of the console chat. Content is opaque here; the ids are Slack's.
const owner = `slack-${Date.now()}@example.com`;
const DOMAIN = "gmx.com";
const envelope = (label: string) => ({ v: 1, wraps: [{ to: "tenant", enc: "e", key: label }], nonce: "n", body: Buffer.from(label).toString("base64url"), by: "tenant", sig: "s" });
const ref = () => randomBytes(16).toString("base64url");

type Agent = { id: string; token: string };
const asAgent = async (agent: Agent, method: string, path: string, body?: unknown) => {
    const response = await fetch(`${API_URL}${path}`, { method, headers: { "content-type": "application/json", authorization: `Bearer ${agent.token}` }, ...(body !== undefined && { body: JSON.stringify(body) }) });
    const text = await response.text();
    return { status: response.status, body: text ? JSON.parse(text) : undefined };
};
const receive = async (agent: Agent) =>
    (await asAgent(agent, "POST", "/agent-runtime/inbox/receive", { waitSeconds: 2 })).body.items as {
        leaseToken: string;
        kind: string;
        id: string;
        message?: { id: string; threadKey: string; slack?: { channel: string; ts: string; threadTs?: string; user: string } };
    }[];
const ack = (agent: Agent, leaseToken: string) => asAgent(agent, "POST", "/agent-runtime/inbox/ack", { leaseToken });

//-- Slack member ids of the agents' own accounts, and of a person in the workspace
const SARA = "U0SARA0001";
const LAN = "U0LAN00001";
const PERSON = "U0PERSON01";
let events = 0;
const event = (place: { channel: string; channelType: string; ts: string; threadTs?: string; user: string }, mentions: string[], visibleTo: string[]) => ({
    eventId: `Ev${Date.now()}${events++}`,
    place,
    mentions,
    visibleTo,
    envelope: envelope("said"),
});

test.describe.serial("slack", () => {
    let headers: Record<string, string>;
    let secretary: Agent;
    let pm: Agent;
    let engineer: Agent;
    let slackId: string;

    const api = async (method: string, path: string, body?: unknown) => {
        const response = await fetch(`${API_URL}${path}`, { method, headers, ...(body !== undefined && { body: JSON.stringify(body) }) });
        const text = await response.text();
        return { status: response.status, body: text ? JSON.parse(text) : undefined };
    };

    test("a company's Slack with its app token; the secretary and the PM connect with their own accounts", async ({ page }) => {
        test.setTimeout(120_000);
        await signInWithNewCompany(page, CONSOLE_URL, { email: owner, company: "Slack Co", domain: DOMAIN });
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

        //-- per-agent sign-in, and the app token as the connector's secret (Slack listens whatever the auth)
        const created = await api("POST", "/connector", {
            ref: ref(), name: "Slack", catalogId: "slack", scope: "COMPANY", auth: "PER_AGENT",
            secretaryAccess: "READ_WRITE", pmAccess: "READ_WRITE", engineerAccess: "READ_WRITE", details: envelope("workspace"), secret: envelope("xapp"),
        });
        expect(created.body).toMatchObject({ kind: "SLACK", hasSecret: true });
        slackId = created.body.id;
        const card = (await asAgent(secretary, "GET", "/agent-runtime/connectors")).body.connectors.find((item: { id: string }) => item.id === slackId);
        expect(card).toMatchObject({ listener: true, secret: expect.objectContaining({ v: 1 }) });

        expect((await asAgent(secretary, "PUT", `/agent-runtime/connections/${slackId}`, { status: "CONNECTED", account: SARA })).status).toBe(200);
        expect((await asAgent(pm, "PUT", `/agent-runtime/connections/${slackId}`, { status: "CONNECTED", account: LAN })).status).toBe(200);
    });

    test("only an agent connected to the app passes messages on", async () => {
        const sent = await asAgent(engineer, "POST", "/agent-runtime/slack/events", event({ channel: "D0SARA", channelType: "im", ts: "100.1", user: PERSON }, [], [SARA]));
        expect(sent.status).toBe(403);
    });

    test("a direct message reaches the agent, once, on a Slack thread of its own (never the console chat)", async () => {
        //-- the PM's connection got it: Slack gives each event to any one connection
        const dm = event({ channel: "D0SARA", channelType: "im", ts: "100.2", user: PERSON }, [], [SARA]);
        expect((await asAgent(pm, "POST", "/agent-runtime/slack/events", dm)).body).toEqual({ deliveredTo: [secretary.id] });
        expect((await asAgent(secretary, "POST", "/agent-runtime/slack/events", dm)).body).toEqual({ deliveredTo: [secretary.id] });

        const [item, ...rest] = await receive(secretary);
        expect(rest).toEqual([]);
        expect(item).toMatchObject({ kind: "MESSAGE", message: { threadKey: "slack:D0SARA:100.2", slack: { channel: "D0SARA", ts: "100.2", user: PERSON } } });
        await ack(secretary, item.leaseToken);
        expect(await receive(secretary)).toEqual([]);
        expect(await receive(pm)).toEqual([]);
        expect((await api("GET", `/agent/${secretary.id}/chat`)).body.messages).toEqual([]);
    });

    test("in a channel: a mention reaches who is mentioned, other talk no one, and a thread an agent posted in reaches it", async () => {
        const channel = { channel: "C0GENERAL", channelType: "channel" };
        const everyone = [SARA, LAN];
        expect((await asAgent(pm, "POST", "/agent-runtime/slack/events", event({ ...channel, ts: "200.1", user: PERSON }, [], everyone))).body).toEqual({ deliveredTo: [] });

        expect((await asAgent(pm, "POST", "/agent-runtime/slack/events", event({ ...channel, ts: "200.2", user: PERSON }, [LAN], everyone))).body).toEqual({ deliveredTo: [pm.id] });
        const [mention] = await receive(pm);
        expect(mention.message!.threadKey).toBe("slack:C0GENERAL:200.2");
        await ack(pm, mention.leaseToken);

        //-- the PM answers in the thread (its own message reaches no one); the next reply there reaches it unmentioned
        expect((await asAgent(secretary, "POST", "/agent-runtime/slack/events", event({ ...channel, ts: "200.3", threadTs: "200.2", user: LAN }, [], everyone))).body).toEqual({ deliveredTo: [] });
        expect((await asAgent(secretary, "POST", "/agent-runtime/slack/events", event({ ...channel, ts: "200.4", threadTs: "200.2", user: PERSON }, [], everyone))).body).toEqual({ deliveredTo: [pm.id] });
        const [reply] = await receive(pm);
        expect(reply.message).toMatchObject({ threadKey: "slack:C0GENERAL:200.2", slack: { ts: "200.4", threadTs: "200.2" } });
        await ack(pm, reply.leaseToken);

        //-- a mention of someone who can't see the channel reaches no one
        expect((await asAgent(pm, "POST", "/agent-runtime/slack/events", event({ ...channel, ts: "200.5", user: PERSON }, [SARA], [LAN]))).body).toEqual({ deliveredTo: [] });
    });

    test("agents don't answer each other's every word: one agent's message reaches another only by a mention", async () => {
        const channel = { channel: "C0GENERAL", channelType: "channel" };
        const everyone = [SARA, LAN];
        //-- the secretary posts in the PM's thread: the PM isn't woken
        expect((await asAgent(pm, "POST", "/agent-runtime/slack/events", event({ ...channel, ts: "200.6", threadTs: "200.2", user: SARA }, [], everyone))).body).toEqual({ deliveredTo: [] });
        //-- nor by a direct message between the two
        expect((await asAgent(pm, "POST", "/agent-runtime/slack/events", event({ channel: "D0BOTH", channelType: "im", ts: "300.1", user: SARA }, [], everyone))).body).toEqual({ deliveredTo: [] });
        //-- a mention does
        expect((await asAgent(pm, "POST", "/agent-runtime/slack/events", event({ ...channel, ts: "200.7", threadTs: "200.2", user: SARA }, [LAN], everyone))).body).toEqual({ deliveredTo: [pm.id] });
        await ack(pm, (await receive(pm))[0].leaseToken);
    });

    test("work asked for in Slack: recorded by the agent, the owner reviews it, and the agent reports back in the thread", async () => {
        const asked = event({ channel: "D0SARA", channelType: "im", ts: "400.1", user: PERSON }, [], [SARA]);
        await asAgent(pm, "POST", "/agent-runtime/slack/events", asked);
        const [item] = await receive(secretary);
        const task = await asAgent(secretary, "POST", "/agent-runtime/tasks", { ref: ref(), kind: "WORK", fromMessageId: item.message!.id, content: envelope("book the room") });
        expect(task.body).toMatchObject({ kind: "WORK", level: "REQUEST", ownerAgentId: secretary.id, createdByUserId: expect.any(String), slackThread: { channel: "D0SARA", threadTs: "400.1" } });
        await ack(secretary, item.leaseToken);

        //-- one task per message; and only the agent it reached records it
        expect((await asAgent(secretary, "POST", "/agent-runtime/tasks", { ref: ref(), kind: "WORK", fromMessageId: item.message!.id, content: envelope("again") })).body.id).toBe(task.body.id);
        expect((await asAgent(pm, "POST", "/agent-runtime/tasks", { ref: ref(), kind: "WORK", fromMessageId: item.message!.id, content: envelope("not mine") })).status).toBe(404);
    });

    test("an agent no longer connected stops getting Slack messages", async () => {
        expect((await asAgent(pm, "PUT", `/agent-runtime/connections/${slackId}`, { status: "FAILED", error: "auth" })).status).toBe(200);
        expect((await asAgent(secretary, "POST", "/agent-runtime/slack/events", event({ channel: "C0GENERAL", channelType: "channel", ts: "500.1", user: PERSON }, [LAN], [SARA, LAN]))).body).toEqual({ deliveredTo: [] });
        expect((await asAgent(pm, "POST", "/agent-runtime/slack/events", event({ channel: "D0SARA", channelType: "im", ts: "500.2", user: PERSON }, [], [SARA]))).status).toBe(403);
    });
});
