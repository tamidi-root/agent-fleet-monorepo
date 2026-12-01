import { randomBytes } from "node:crypto";

import { expect, test } from "@playwright/test";

import { API_URL, CONSOLE_URL } from "../playwright.config";
import { completeSetup, consoleApi, hostSession, registerComputer, signInWithNewCompany } from "../support/helpers.mjs";

//-- R1 of design/agent-runtime-plan.md: the platform side of the agent loop, driven as two stand-in runtimes would.
//-- Content is opaque here (envelopes are tested in agent-keys.spec): only delivery, leases and task flow.
const owner = `loop-${Date.now()}@example.com`;
const DOMAIN = "aol.com";

const envelope = (label: string) => ({ v: 1, wraps: [{ to: "tenant", enc: "e", key: label }], nonce: "n", body: Buffer.from(label).toString("base64url"), by: "tenant", sig: "s" });
const ref = () => randomBytes(16).toString("base64url");

type Agent = { id: string; token: string };
const call = async (agent: Agent, method: string, path: string, body?: unknown) => {
    const response = await fetch(`${API_URL}${path}`, {
        method,
        headers: { "content-type": "application/json", authorization: `Bearer ${agent.token}` },
        ...(body !== undefined && { body: JSON.stringify(body) }),
    });
    const text = await response.text();
    return { status: response.status, body: text ? JSON.parse(text) : undefined };
};
const receive = async (agent: Agent, options: { waitSeconds?: number; leaseSeconds?: number } = {}) =>
    (await call(agent, "POST", "/agent-runtime/inbox/receive", { waitSeconds: options.waitSeconds ?? 3, ...(options.leaseSeconds && { leaseSeconds: options.leaseSeconds }) })).body.items as {
        leaseToken: string;
        kind: string;
        id: string;
        receiveCount: number;
        task?: { id: string; status: string; attempts: number; waitingOn: string[] };
        message?: { id: string; envelope: { key?: string; wraps: { key: string }[] } };
    }[];

test.describe.serial("agent loop", () => {
    let pm: Agent;
    let engineer: Agent;

    test("two agents with computers get their sessions", async ({ page }) => {
        await signInWithNewCompany(page, CONSOLE_URL, { email: owner, company: "Loop Co", domain: DOMAIN });
        await completeSetup(API_URL, owner, { computer: false });
        const { headers } = await consoleApi(API_URL, owner);

        //-- hiring needs a computer in the company: both are registered first
        const computers = { Lan: await registerComputer(API_URL, owner, "lan-box"), Minh: await registerComputer(API_URL, owner, "minh-box") };
        const hire = async (name: "Lan" | "Minh", role: string) => {
            const created = await (await fetch(`${API_URL}/agent`, { method: "POST", headers, body: JSON.stringify({ name, role, skills: [], email: `${name.toLowerCase()}@${DOMAIN}` }) })).json();
            const computerId = computers[name];
            expect((await fetch(`${API_URL}/agent/${created.id}/computer`, { method: "PUT", headers, body: JSON.stringify({ computerId }) })).ok).toBeTruthy();
            const host = await hostSession(API_URL, computerId);
            const session = await (await fetch(`${API_URL}/host/agents/${created.id}/session`, { method: "POST", headers: { authorization: `Bearer ${host.accessToken}` } })).json();
            return { id: created.id as string, token: session.token as string };
        };
        pm = await hire("Lan", "PROJECT_MANAGER");
        engineer = await hire("Minh", "ENGINEER");

        //-- the config: who the agent is, versioned
        const config = (await call(engineer, "GET", "/agent-runtime/config")).body;
        expect(config).toMatchObject({ agentId: engineer.id, name: "Minh", role: "ENGINEER", projects: [] });
        expect(config.version).toMatch(/^[A-Za-z0-9_-]{22}$/);
        expect(config.skills.some((skill: { required: boolean }) => skill.required)).toBe(true);
        expect((await call(engineer, "POST", "/agent-runtime/status", { runtimeVersion: "0.1.0" })).body).toEqual({ ok: true });
    });

    test("relay: a message is delivered once, inline, and the outbox key makes a repeat the same message", async () => {
        const body = { threadKey: "standup", toAgentIds: [engineer.id], dedupeKey: "lan-standup-1", envelope: envelope("hello") };
        const sent = (await call(pm, "POST", "/agent-runtime/relay/send", body)).body;
        expect((await call(pm, "POST", "/agent-runtime/relay/send", body)).body).toEqual(sent);

        const [item, ...rest] = await receive(engineer);
        expect(rest).toEqual([]);
        expect(item).toMatchObject({ kind: "MESSAGE", id: sent.id, receiveCount: 1 });
        expect(item.message!.envelope.wraps[0].key).toBe("hello");
        expect((await call(engineer, "POST", "/agent-runtime/inbox/ack", { leaseToken: item.leaseToken })).status).toBe(200);
        expect(await receive(engineer, { waitSeconds: 1 })).toEqual([]);

        //-- only to teammates
        expect((await call(pm, "POST", "/agent-runtime/relay/send", { ...body, dedupeKey: "x", toAgentIds: ["0".repeat(24)] })).status).toBe(404);
    });

    test("leases: an item not acknowledged comes back, and the old lease stops working", async () => {
        await call(pm, "POST", "/agent-runtime/relay/send", { threadKey: "review", toAgentIds: [engineer.id], dedupeKey: "lan-review-1", envelope: envelope("review please") });
        const [first] = await receive(engineer, { leaseSeconds: 10 });
        expect(first.receiveCount).toBe(1);
        await new Promise((resolve) => setTimeout(resolve, 11_000));

        const [again] = await receive(engineer, { leaseSeconds: 60 });
        expect(again).toMatchObject({ id: first.id, receiveCount: 2 });
        expect(again.leaseToken).not.toBe(first.leaseToken);
        expect((await call(engineer, "POST", "/agent-runtime/inbox/ack", { leaseToken: first.leaseToken })).status).toBe(403);
        expect((await call(engineer, "POST", "/agent-runtime/inbox/extend", { leaseToken: again.leaseToken, leaseSeconds: 120 })).status).toBe(200);
        expect((await call(engineer, "POST", "/agent-runtime/inbox/ack", { leaseToken: again.leaseToken })).status).toBe(200);
    });

    test("who may give whom what: work from the project's PM down, questions one level up, decisions through the secretary", async () => {
        const refused = async (agent: Agent, body: object) => {
            const response = await call(agent, "POST", "/agent-runtime/tasks", { ref: ref(), content: envelope("x"), ...body });
            expect(response.status).toBe(403);
            expect(response.body.name).toBe("TASK_NOT_ALLOWED");
        };
        //-- no shared project yet: not even the PM can hand out work
        await refused(pm, { kind: "WORK", ownerAgentId: engineer.id });

        const { headers } = await consoleApi(API_URL, owner);
        await (await fetch(`${API_URL}/project`, { method: "POST", headers, body: JSON.stringify({ name: "Checkout", pmId: pm.id, engineerIds: [engineer.id] }) })).json();
        await refused(engineer, { kind: "WORK", ownerAgentId: pm.id });
        await refused(pm, { kind: "QUESTION", ownerAgentId: engineer.id });
        await refused(engineer, { kind: "DECISION" });
        await refused(pm, { kind: "DECISION" });

        //-- anyone can ask a person for help
        const help = await call(engineer, "POST", "/agent-runtime/tasks", { ref: ref(), kind: "HELP", content: envelope("captcha on GitHub sign-up") });
        expect(help.body).toMatchObject({ kind: "HELP", status: "READY", ownerUserId: expect.any(String) });
    });

    test("tasks: work, a question, the answer accepted, the work resumed and accepted", async () => {
        //-- the PM hands the engineer a task on their project
        const work = (await call(pm, "POST", "/agent-runtime/tasks", { ref: ref(), kind: "WORK", ownerAgentId: engineer.id, content: envelope("add SSO") })).body;
        expect(work).toMatchObject({ status: "READY", ownerAgentId: engineer.id, createdByAgentId: pm.id, attempts: 0 });

        const [leased] = await receive(engineer);
        expect(leased.task).toMatchObject({ id: work.id, status: "IN_PROGRESS", attempts: 1 });
        await call(engineer, "PUT", `/agent-runtime/tasks/${work.id}`, { leaseToken: leased.leaseToken, progress: envelope("checkpoint 1") });

        //-- a question: the work waits on it and gives its lease back
        const question = (await call(engineer, "POST", "/agent-runtime/tasks", { ref: ref(), kind: "QUESTION", ownerAgentId: pm.id, parentId: work.id, content: envelope("Google only?"), blocks: { taskId: work.id, leaseToken: leased.leaseToken } })).body;
        expect((await call(engineer, "GET", `/agent-runtime/tasks/${work.id}`)).body).toMatchObject({ status: "WAITING", waitingOn: [question.id] });
        expect((await call(engineer, "PUT", `/agent-runtime/tasks/${work.id}`, { leaseToken: leased.leaseToken, status: "REVIEW" })).status).toBe(403);

        //-- the PM answers; the asker accepts the answer
        const [asked] = await receive(pm);
        expect(asked.task).toMatchObject({ id: question.id, status: "IN_PROGRESS" });
        expect((await call(pm, "PUT", `/agent-runtime/tasks/${question.id}`, { leaseToken: asked.leaseToken, status: "DONE" })).status).toBe(422);
        expect((await call(pm, "PUT", `/agent-runtime/tasks/${question.id}`, { leaseToken: asked.leaseToken, status: "REVIEW", outputs: envelope("Google and Microsoft") })).body).toMatchObject({ status: "REVIEW" });
        expect((await call(engineer, "PUT", `/agent-runtime/tasks/${question.id}`, { status: "DONE" })).body).toMatchObject({ status: "DONE" });

        //-- the work is ready again and resumes
        const [resumed] = await receive(engineer);
        expect(resumed.task).toMatchObject({ id: work.id, status: "IN_PROGRESS", attempts: 2, waitingOn: [] });
        await call(engineer, "PUT", `/agent-runtime/tasks/${work.id}`, { leaseToken: resumed.leaseToken, status: "REVIEW", outputs: envelope("PR #12") });

        //-- "done" is the creator's call, not the owner's
        expect((await call(engineer, "PUT", `/agent-runtime/tasks/${work.id}`, { status: "DONE" })).status).toBe(403);
        expect((await call(pm, "PUT", `/agent-runtime/tasks/${work.id}`, { status: "DONE" })).body).toMatchObject({ status: "DONE" });
        expect(await receive(engineer, { waitSeconds: 1 })).toEqual([]);
    });

    test("a project shows in the agent's config and projects, and a change bumps the config", async () => {
        const before = (await call(engineer, "GET", "/agent-runtime/config")).body;
        expect(before.projects).toEqual([expect.objectContaining({ name: "Checkout" })]);
        const [project] = (await call(engineer, "GET", "/agent-runtime/projects")).body.projects;
        expect(project).toMatchObject({ name: "Checkout", members: expect.any(Array) });

        const { headers } = await consoleApi(API_URL, owner);
        expect((await fetch(`${API_URL}/project/${project.id}`, { method: "PUT", headers, body: JSON.stringify({ name: "Checkout v2" }) })).ok).toBeTruthy();
        const after = (await call(engineer, "GET", "/agent-runtime/config")).body;
        expect(after.version).not.toBe(before.version);
        expect(after.projects).toEqual([expect.objectContaining({ id: project.id, name: "Checkout v2" })]);
    });
});
