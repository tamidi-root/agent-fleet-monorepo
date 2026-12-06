import { randomBytes } from "node:crypto";

import { Redis } from "ioredis";
import { MongoClient } from "mongodb";

import { expect, test } from "@playwright/test";

import { API_URL, CONSOLE_URL, E2E_DB, QUEUE_PREFIX, REDIS_NAMESPACE } from "../playwright.config";
import { completeSetup, consoleApi, hostSession, registerComputer, signInWithNewCompany } from "../support/helpers.mjs";

//-- R1 of design/agent-runtime-plan.md and design/task-loop-plan.md: the platform side of the agent loop, driven as
//-- stand-in runtimes would. Content is opaque here (envelopes are tested in agent-keys.spec): only delivery, leases,
//-- who may give whom what, and the task flow with hand-ins and reviews.
const owner = `loop-${Date.now()}@example.com`;

const envelope = (label: string) => ({ v: 1, wraps: [{ to: "tenant", enc: "e", key: label }], nonce: "n", body: Buffer.from(label).toString("base64url"), by: "tenant", sig: "s" });
const ref = () => randomBytes(16).toString("base64url");

//-- the e2e backend's inbox queues (the Redis driver), as the backend names them: under its namespace, then this run's prefix
const inboxRedis = () => new Redis("redis://localhost:6379", { keyPrefix: `agent-fleet:e2e:inbox:${QUEUE_PREFIX}:` });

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
        task?: { id: string; status: string; attempts: number; waitingOn: string[]; level?: string; reopens: number };
        message?: { id: string; envelope: { key?: string; wraps: { key: string }[] } };
    }[];

test.describe.serial("agent loop", () => {
    let secretary: Agent;
    let pm: Agent;
    let engineer: Agent;
    let teammate: Agent;
    let outsider: Agent;
    let checkoutId: string;

    test("five agents with computers get their sessions", async ({ page }) => {
        await signInWithNewCompany(page, CONSOLE_URL, { email: owner, company: "Loop Co" });
        await completeSetup(API_URL, owner, { computer: false });
        const { headers } = await consoleApi(API_URL, owner);

        const hire = async (name: string, role: string) => {
            //-- hiring needs a computer in the company: each gets its own
            const computerId = await registerComputer(API_URL, owner, `${name.toLowerCase()}-box`);
            const created = await (await fetch(`${API_URL}/agent`, { method: "POST", headers, body: JSON.stringify({ name, role, skills: [] }) })).json();
            expect((await fetch(`${API_URL}/agent/${created.id}/computer`, { method: "PUT", headers, body: JSON.stringify({ computerId }) })).ok).toBeTruthy();
            const host = await hostSession(API_URL, computerId);
            const session = await (await fetch(`${API_URL}/host/agents/${created.id}/session`, { method: "POST", headers: { authorization: `Bearer ${host.accessToken}` } })).json();
            return { id: created.id as string, token: session.token as string };
        };
        secretary = await hire("Sara", "SECRETARY");
        pm = await hire("Lan", "PROJECT_MANAGER");
        engineer = await hire("Minh", "ENGINEER");
        teammate = await hire("Khoa", "ENGINEER");
        outsider = await hire("Tu", "ENGINEER");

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

    test("an acknowledged message stays delivered: a spare pointer for it is dropped", async () => {
        const sent = (await call(pm, "POST", "/agent-runtime/relay/send", { threadKey: "spare", toAgentIds: [engineer.id], dedupeKey: "lan-spare-1", envelope: envelope("once") })).body;
        const [item] = await receive(engineer);
        expect(item).toMatchObject({ kind: "MESSAGE", id: sent.id });

        const redis = inboxRedis();
        const client = await MongoClient.connect(E2E_DB);
        try {
            //-- the outbox row is there until the ack, then gone
            const rows = client.db().collection("inboxdelivery");
            const row = await rows.findOne({ agentId: engineer.id, kind: "MESSAGE", itemId: sent.id });
            expect(row).not.toBeNull();
            expect((await call(engineer, "POST", "/agent-runtime/inbox/ack", { leaseToken: item.leaseToken })).status).toBe(200);
            expect(await rows.findOne({ _id: row!._id })).toBeNull();

            //-- a spare pointer (as the sweeper may send) after the ack: dropped, not delivered again
            await redis.multi().hset(`${engineer.id}:body`, "spare", JSON.stringify({ kind: "MESSAGE", id: sent.id, delivery: String(row!._id) })).rpush(`${engineer.id}:ready`, "spare").exec();
            expect(await receive(engineer, { waitSeconds: 1 })).toEqual([]);
            expect(await redis.zscore(`${engineer.id}:inflight`, "spare")).toBeNull();
        } finally {
            redis.disconnect();
            await client.close();
        }
    });

    test("a message whose pointer was lost is sent again by the sweeper", async () => {
        //-- the sweep job runs every minute in e2e (TASK_SWEEP_CRON), on the job scheduler (its schedules synced as a deploy does)
        test.setTimeout(200_000);
        expect((await fetch(`${API_URL}/job`, { method: "POST" })).ok).toBeTruthy();
        const sent = (await call(pm, "POST", "/agent-runtime/relay/send", { threadKey: "lost", toAgentIds: [engineer.id], dedupeKey: "lan-lost-1", envelope: envelope("lost") })).body;
        const redis = inboxRedis();
        const client = await MongoClient.connect(E2E_DB);
        try {
            //-- the pointer goes out after the commit: once it has, it is lost (a failed send, the dead letters) and only the
            //-- outbox row is left, sent long ago
            const rows = client.db().collection("inboxdelivery");
            await expect.poll(async () => (await rows.findOne({ agentId: engineer.id, kind: "MESSAGE", itemId: sent.id }))?.sends).toBe(1);
            await redis.del(`${engineer.id}:ready`, `${engineer.id}:body`);
            const long = new Date(Date.now() - 3600_000);
            await rows.updateOne({ agentId: engineer.id, kind: "MESSAGE", itemId: sent.id }, { $set: { queuedAt: long, createdAt: long } });
            expect(await receive(engineer, { waitSeconds: 1 })).toEqual([]);

            const deadline = Date.now() + 180_000;
            let items: Awaited<ReturnType<typeof receive>> = [];
            while (!items.length && Date.now() < deadline) items = await receive(engineer, { waitSeconds: 10 });
            expect(items).toEqual([expect.objectContaining({ kind: "MESSAGE", id: sent.id })]);
            await call(engineer, "POST", "/agent-runtime/inbox/ack", { leaseToken: items[0].leaseToken });
        } finally {
            redis.disconnect();
            await client.close();
        }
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

    test("who may give whom what: orders to PMs, work items to the project's engineers, questions to teammates or up", async () => {
        const create = (agent: Agent, body: object) => call(agent, "POST", "/agent-runtime/tasks", { ref: ref(), content: envelope("x"), ...body });
        const refused = async (agent: Agent, body: object) => {
            const response = await create(agent, body);
            expect(response.status).toBe(403);
            expect(response.body.name).toBe("TASK_NOT_ALLOWED");
        };
        //-- no shared project yet: not even the PM can hand out work
        await refused(pm, { kind: "WORK", ownerAgentId: engineer.id });

        const { headers } = await consoleApi(API_URL, owner);
        checkoutId = (await (await fetch(`${API_URL}/project`, { method: "POST", headers, body: JSON.stringify({ name: "Checkout", pmId: pm.id, engineerIds: [engineer.id, teammate.id] }) })).json()).id;
        await (await fetch(`${API_URL}/project`, { method: "POST", headers, body: JSON.stringify({ name: "Billing", engineerIds: [outsider.id] }) })).json();

        await refused(engineer, { kind: "WORK", ownerAgentId: pm.id });
        await refused(secretary, { kind: "WORK", ownerAgentId: engineer.id });
        await refused(engineer, { kind: "WORK", ownerAgentId: teammate.id });
        await refused(pm, { kind: "QUESTION", ownerAgentId: engineer.id });
        await refused(engineer, { kind: "QUESTION", ownerAgentId: outsider.id });
        await refused(engineer, { kind: "DECISION" });
        await refused(pm, { kind: "DECISION" });

        expect((await create(secretary, { kind: "WORK", ownerAgentId: pm.id })).body).toMatchObject({ level: "ORDER", reopens: 0 });
        //-- work with an engineer is always on a project
        expect((await create(pm, { kind: "WORK", ownerAgentId: engineer.id })).body).toMatchObject({ name: "BAD_USER_INPUT" });
        expect((await create(pm, { kind: "WORK", ownerAgentId: engineer.id, projectId: checkoutId })).body).toMatchObject({ level: "WORK_ITEM" });
        //-- engineers on the same project ask each other
        expect((await create(engineer, { kind: "QUESTION", ownerAgentId: teammate.id, projectId: checkoutId })).status).toBe(200);
        expect((await create(pm, { kind: "QUESTION", ownerAgentId: secretary.id })).status).toBe(200);
        expect((await create(secretary, { kind: "DECISION" })).body).toMatchObject({ kind: "DECISION", ownerUserId: expect.any(String) });
        //-- anyone can ask a person for help
        expect((await create(engineer, { kind: "HELP", content: envelope("captcha on GitHub sign-up") })).body).toMatchObject({ kind: "HELP", status: "READY", ownerUserId: expect.any(String) });

        //-- clear the inboxes for the flows below
        for (const agent of [secretary, pm, engineer, teammate]) {
            for (const item of await receive(agent, { waitSeconds: 1 })) {
                if (item.task) await call(agent, "PUT", `/agent-runtime/tasks/${item.task.id}`, { leaseToken: item.leaseToken, status: "FAILED", reason: "test" });
                else await call(agent, "POST", "/agent-runtime/inbox/ack", { leaseToken: item.leaseToken });
            }
        }
    });

    test("knowledge: the secretary reads every project; the company's is everyone's; the secretary and a PM write", async () => {
        const { headers } = await consoleApi(API_URL, owner);
        const names = async (agent: Agent) => ((await call(agent, "GET", "/agent-runtime/projects")).body.projects as { name: string }[]).map((project) => project.name).sort();
        //-- the secretary isn't on either project, and reads both; the others their own
        expect(await names(secretary)).toEqual(["Billing", "Checkout"]);
        expect(await names(pm)).toEqual(["Checkout"]);
        expect(await names(outsider)).toEqual(["Billing"]);
        expect(((await call(secretary, "GET", "/agent-runtime/config")).body.projects as { name: string }[]).map((project) => project.name).sort()).toEqual(["Billing", "Checkout"]);

        //-- the owner adds company knowledge and Checkout's
        const company = (await (await fetch(`${API_URL}/knowledge`, { method: "POST", headers, body: JSON.stringify({ kind: "REFERENCE", content: envelope("office hours") }) })).json()) as { company: { id: string }[] };
        await fetch(`${API_URL}/knowledge`, { method: "POST", headers, body: JSON.stringify({ projectId: checkoutId, kind: "GUIDELINE", content: envelope("checkout style") }) });
        const read = async (agent: Agent) => (await call(agent, "GET", "/agent-runtime/knowledge")).body as { items: { projectId?: string }[]; writesCompany: boolean; writesProjects: string[] };
        expect((await read(secretary)).items).toHaveLength(2);
        expect((await read(outsider)).items.map((item) => item.projectId)).toEqual([undefined]);
        expect(await read(pm)).toMatchObject({ writesCompany: false, writesProjects: [checkoutId] });
        expect(await read(engineer)).toMatchObject({ writesCompany: false, writesProjects: [] });

        //-- writing: the secretary anywhere, a PM its own project, an engineer nowhere
        const write = (agent: Agent, body: object) => call(agent, "POST", "/agent-runtime/knowledge", { kind: "GUIDELINE", content: envelope("x"), ...body });
        expect((await write(secretary, {})).status).toBe(200);
        expect((await write(pm, { projectId: checkoutId })).status).toBe(200);
        expect((await write(pm, {})).status).toBe(403);
        expect((await write(engineer, { projectId: checkoutId })).status).toBe(403);
        const billingId = ((await call(secretary, "GET", "/agent-runtime/projects")).body.projects as { id: string; name: string }[]).find((project) => project.name === "Billing")!.id;
        expect((await write(pm, { projectId: billingId })).status).toBe(403);
        expect((await call(pm, "PUT", `/agent-runtime/knowledge/${company.company[0].id}`, { kind: "REFERENCE", content: envelope("y") })).status).toBe(403);
        //-- what an agent changed shows who changed it
        expect((await call(secretary, "PUT", `/agent-runtime/knowledge/${company.company[0].id}`, { kind: "REFERENCE", content: envelope("office hours, updated") })).status).toBe(200);
        const list = (await (await fetch(`${API_URL}/knowledge`, { headers })).json()) as { company: { id: string; addedBy?: string; updatedBy?: string }[]; projects: unknown[] };
        expect(list.company.find((item) => item.id === company.company[0].id)).toMatchObject({ updatedBy: "Sara" });
        expect(list.projects).toHaveLength(2);
    });

    test("tasks: work, a question, the answer accepted, the work resumed, reviewed and accepted", async () => {
        //-- the PM hands the engineer a task on their project
        const work = (await call(pm, "POST", "/agent-runtime/tasks", { ref: ref(), kind: "WORK", ownerAgentId: engineer.id, projectId: checkoutId, content: envelope("add SSO") })).body;
        expect(work).toMatchObject({ status: "READY", ownerAgentId: engineer.id, createdByAgentId: pm.id, attempts: 0 });

        const [leased] = await receive(engineer);
        expect(leased.task).toMatchObject({ id: work.id, status: "IN_PROGRESS", attempts: 1 });
        await call(engineer, "PUT", `/agent-runtime/tasks/${work.id}`, { leaseToken: leased.leaseToken, progress: envelope("checkpoint 1") });

        //-- a question: the work waits on it and gives its lease back
        const question = (await call(engineer, "POST", "/agent-runtime/tasks", { ref: ref(), kind: "QUESTION", ownerAgentId: pm.id, parentId: work.id, projectId: checkoutId, content: envelope("Google only?"), blocks: { taskId: work.id, leaseToken: leased.leaseToken } })).body;
        expect((await call(engineer, "GET", `/agent-runtime/tasks/${work.id}`)).body).toMatchObject({ status: "WAITING", waitingOn: [question.id] });
        expect((await call(engineer, "PUT", `/agent-runtime/tasks/${work.id}`, { leaseToken: leased.leaseToken, status: "REVIEW" })).status).toBe(403);

        //-- the PM answers; the asker gets a review item and accepts the answer
        const [asked] = await receive(pm);
        expect(asked.task).toMatchObject({ id: question.id, status: "IN_PROGRESS" });
        expect((await call(pm, "PUT", `/agent-runtime/tasks/${question.id}`, { leaseToken: asked.leaseToken, status: "DONE" })).status).toBe(422);
        expect((await call(pm, "PUT", `/agent-runtime/tasks/${question.id}`, { leaseToken: asked.leaseToken, status: "REVIEW", outputs: envelope("Google and Microsoft") })).body).toMatchObject({ status: "REVIEW" });
        const [answered] = await receive(engineer);
        expect(answered).toMatchObject({ kind: "REVIEW", id: question.id });
        expect((await call(engineer, "PUT", `/agent-runtime/tasks/${question.id}`, { status: "DONE" })).body).toMatchObject({ status: "DONE" });
        await call(engineer, "POST", "/agent-runtime/inbox/ack", { leaseToken: answered.leaseToken });

        //-- the work is ready again and resumes; work is handed in with evidence only
        const [resumed] = await receive(engineer);
        expect(resumed.task).toMatchObject({ id: work.id, status: "IN_PROGRESS", attempts: 2, waitingOn: [] });
        expect((await call(engineer, "PUT", `/agent-runtime/tasks/${work.id}`, { leaseToken: resumed.leaseToken, status: "REVIEW" })).status).toBe(422);
        await call(engineer, "PUT", `/agent-runtime/tasks/${work.id}`, { leaseToken: resumed.leaseToken, status: "REVIEW", handIn: { ref: ref(), envelope: envelope("PR #12") } });

        //-- "done" is the giver's call, with a review
        expect((await call(engineer, "PUT", `/agent-runtime/tasks/${work.id}`, { status: "DONE" })).status).toBe(403);
        expect((await call(pm, "PUT", `/agent-runtime/tasks/${work.id}`, { status: "DONE" })).status).toBe(422);
        const [toReview] = await receive(pm);
        expect(toReview).toMatchObject({ kind: "REVIEW", id: work.id });
        expect((await call(pm, "PUT", `/agent-runtime/tasks/${work.id}`, { review: { ref: ref(), verdict: "ACCEPT", envelope: envelope("good") } })).body).toMatchObject({ status: "DONE" });
        await call(pm, "POST", "/agent-runtime/inbox/ack", { leaseToken: toReview.leaseToken });
        //-- the receiver hears about the review
        const [reviewed, ...more] = await receive(engineer);
        expect(more).toEqual([]);
        expect(reviewed).toMatchObject({ kind: "REVIEWED", id: work.id, task: { status: "DONE" } });
        await call(engineer, "POST", "/agent-runtime/inbox/ack", { leaseToken: reviewed.leaseToken });
    });

    test("the owner gives work to the secretary or a PM, never an engineer", async () => {
        const { headers } = await consoleApi(API_URL, owner);
        const give = (ownerAgentId: string) => fetch(`${API_URL}/task`, { method: "POST", headers, body: JSON.stringify({ ref: ref(), ownerAgentId, content: envelope("x") }) });
        const refused = await give(engineer.id);
        expect(refused.status).toBe(403);
        expect((await refused.json()).name).toBe("TASK_NOT_ALLOWED");
        const order = await (await give(pm.id)).json();
        //-- an order is for a project only when the owner names one
        expect(order).toMatchObject({ level: "ORDER", ownerAgentId: pm.id, createdByUserId: expect.any(String) });
        expect(order.projectId).toBeUndefined();

        //-- on an order the owner gave it directly, the PM may raise a decision itself
        const [leased] = await receive(pm);
        expect(leased.task).toMatchObject({ id: order.id, level: "ORDER" });
        const decision = await call(pm, "POST", "/agent-runtime/tasks", { ref: ref(), kind: "DECISION", parentId: order.id, content: envelope("cut scope?") });
        expect(decision.body).toMatchObject({ kind: "DECISION" });
        await call(pm, "PUT", `/agent-runtime/tasks/${order.id}`, { leaseToken: leased.leaseToken, status: "FAILED", reason: "test" });
    });

    test("work the owner gave in chat: the secretary records it with the owner as giver; an engineer can't", async () => {
        const { headers } = await consoleApi(API_URL, owner);
        const say = async (agentId: string) => (await (await fetch(`${API_URL}/agent/${agentId}/chat`, { method: "POST", headers, body: JSON.stringify({ dedupeKey: ref(), envelope: envelope("please plan the launch") }) })).json()).id as string;
        const toSecretary = await say(secretary.id);
        const record = (agent: Agent, fromMessageId: string) => call(agent, "POST", "/agent-runtime/tasks", { ref: ref(), kind: "WORK", fromMessageId, content: envelope("launch plan") });

        const recorded = (await record(secretary, toSecretary)).body;
        expect(recorded).toMatchObject({ level: "REQUEST", ownerAgentId: secretary.id, createdByUserId: expect.any(String), fromMessageId: toSecretary });
        expect((await record(secretary, toSecretary)).body.id).toBe(recorded.id);
        expect((await record(engineer, toSecretary)).status).toBe(404);
        const toEngineer = await say(engineer.id);
        expect((await record(engineer, toEngineer)).status).toBe(403);

        //-- tidy: the recorded request and the chat messages
        for (const agent of [secretary, engineer]) {
            for (const item of await receive(agent, { waitSeconds: 1 })) {
                if (item.task) await call(agent, "PUT", `/agent-runtime/tasks/${item.task.id}`, { leaseToken: item.leaseToken, status: "FAILED", reason: "test" });
                else await call(agent, "POST", "/agent-runtime/inbox/ack", { leaseToken: item.leaseToken });
            }
        }
    });

    test("down the line and back: request → order → two work items, a reopen, reviews at every level, the owner accepts", async () => {
        const { headers } = await consoleApi(API_URL, owner);
        const one = async (agent: Agent, kind = "TASK") => {
            const items = await receive(agent);
            const item = items.find((candidate) => candidate.kind === kind);
            expect(item, `${kind} for ${agent.id}`).toBeTruthy();
            return item!;
        };
        const handIn = (agent: Agent, id: string, leaseToken: string) => call(agent, "PUT", `/agent-runtime/tasks/${id}`, { leaseToken, status: "REVIEW", handIn: { ref: ref(), envelope: envelope("evidence") } });
        const review = (agent: Agent, id: string, verdict: string) => call(agent, "PUT", `/agent-runtime/tasks/${id}`, { review: { ref: ref(), verdict, envelope: envelope(verdict) } });

        //-- the owner → the secretary
        const request = await (await fetch(`${API_URL}/task`, { method: "POST", headers, body: JSON.stringify({ ref: ref(), ownerAgentId: secretary.id, deadline: Date.now() + 7 * 86400_000, content: envelope("utils library") }) })).json();
        expect(request).toMatchObject({ level: "REQUEST", status: "READY" });

        //-- the secretary breaks it into an order for the PM and waits on it
        const atSecretary = await one(secretary);
        await call(secretary, "PUT", `/agent-runtime/tasks/${request.id}`, { leaseToken: atSecretary.leaseToken, estimate: Date.now() + 5 * 86400_000 });
        const order = (await call(secretary, "POST", "/agent-runtime/tasks", { ref: ref(), kind: "WORK", ownerAgentId: pm.id, parentId: request.id, projectId: checkoutId, content: envelope("order") })).body;
        expect(order.level).toBe("ORDER");
        expect((await handIn(secretary, request.id, atSecretary.leaseToken)).status).toBe(422);
        expect((await call(secretary, "PUT", `/agent-runtime/tasks/${request.id}`, { leaseToken: atSecretary.leaseToken, waitOn: [order.id] })).body).toMatchObject({ status: "WAITING", waitingOn: [order.id] });

        //-- the PM breaks the order into two work items
        const atPm = await one(pm);
        expect(atPm.task).toMatchObject({ id: order.id, level: "ORDER" });
        const items = [];
        for (const owner of [engineer, teammate]) {
            items.push((await call(pm, "POST", "/agent-runtime/tasks", { ref: ref(), kind: "WORK", ownerAgentId: owner.id, parentId: order.id, projectId: checkoutId, content: envelope("item") })).body);
        }
        //-- a task waits only on its own children
        expect((await call(pm, "PUT", `/agent-runtime/tasks/${order.id}`, { leaseToken: atPm.leaseToken, waitOn: [request.id] })).status).toBe(422);
        await call(pm, "PUT", `/agent-runtime/tasks/${order.id}`, { leaseToken: atPm.leaseToken, waitOn: items.map((item) => item.id) });

        //-- Minh's is reopened once, then accepted; Khoa's accepted at once
        const atMinh = await one(engineer);
        await call(engineer, "PUT", `/agent-runtime/tasks/${items[0].id}`, { leaseToken: atMinh.leaseToken, estimate: Date.now() + 86400_000 });
        await handIn(engineer, items[0].id, atMinh.leaseToken);
        const minhReview = await one(pm, "REVIEW");
        expect((await review(teammate, items[0].id, "ACCEPT")).status).toBe(403);
        expect((await review(pm, items[0].id, "REOPEN")).body).toMatchObject({ status: "READY", reopens: 1 });
        await call(pm, "POST", "/agent-runtime/inbox/ack", { leaseToken: minhReview.leaseToken });
        const again = await one(engineer);
        expect(again.task).toMatchObject({ id: items[0].id, reopens: 1, attempts: 2 });
        await call(engineer, "PUT", `/agent-runtime/tasks/${items[0].id}`, { leaseToken: again.leaseToken, estimate: Date.now() + 2 * 86400_000 });
        await handIn(engineer, items[0].id, again.leaseToken);
        await one(pm, "REVIEW");
        expect((await review(pm, items[0].id, "ACCEPT")).body).toMatchObject({ status: "DONE" });

        const atKhoa = await one(teammate);
        await handIn(teammate, items[1].id, atKhoa.leaseToken);
        await one(pm, "REVIEW");
        expect((await review(pm, items[1].id, "ACCEPT_WITH_FOLLOWUPS")).body).toMatchObject({ status: "DONE" });

        //-- both accepted: the order wakes; the PM hands it in; the secretary reviews it
        const orderBack = await one(pm);
        expect(orderBack.task).toMatchObject({ id: order.id, status: "IN_PROGRESS", waitingOn: [] });
        await handIn(pm, order.id, orderBack.leaseToken);
        await one(secretary, "REVIEW");
        expect((await review(secretary, order.id, "ACCEPT")).body).toMatchObject({ status: "DONE" });

        //-- the request wakes; the secretary hands it in to the owner, who reviews it in the console
        const requestBack = await one(secretary);
        expect(requestBack.task).toMatchObject({ id: request.id, waitingOn: [] });
        await handIn(secretary, request.id, requestBack.leaseToken);
        expect((await fetch(`${API_URL}/task/${order.id}/review`, { method: "POST", headers, body: JSON.stringify({ review: { ref: ref(), verdict: "ACCEPT", envelope: envelope("x") } }) })).status).toBe(403);
        const accepted = await (await fetch(`${API_URL}/task/${request.id}/review`, { method: "POST", headers, body: JSON.stringify({ review: { ref: ref(), verdict: "ACCEPT", envelope: envelope("well done") } }) })).json();
        expect(accepted).toMatchObject({ status: "DONE" });

        //-- the record: hand-ins, reviews and re-estimates in the clear, content sealed
        const detail = await (await fetch(`${API_URL}/task/${items[0].id}`, { headers })).json();
        expect(detail.events.map((event: { type: string; verdict?: string }) => event.verdict || event.type)).toEqual(["HANDED_IN", "REOPEN", "RE_ESTIMATED", "HANDED_IN", "ACCEPT"]);
        const tree = await (await fetch(`${API_URL}/task/${request.id}`, { headers })).json();
        expect(tree.children.map((child: { id: string }) => child.id)).toEqual([order.id]);
        //-- the project's task board lists the work items
        expect((await (await fetch(`${API_URL}/project/${checkoutId}/tasks`, { headers })).json()).tasks.map((task: { id: string }) => task.id)).toEqual(expect.arrayContaining(items.map((item) => item.id)));
        expect((await call(pm, "GET", "/agent-runtime/tasks/open")).body.tasks.map((task: { id: string }) => task.id)).not.toContain(order.id);
        const team = (await call(engineer, "GET", "/agent-runtime/team")).body;
        expect(team.members.find((member: { id: string }) => member.id === pm.id)).toMatchObject({ role: "PROJECT_MANAGER", manages: [checkoutId] });
    });

    test("agents reviewing agents stop after three reopens: the fourth fails the item and wakes its parent", async () => {
        const one = async (agent: Agent, kind = "TASK") => {
            const item = (await receive(agent)).find((candidate) => candidate.kind === kind);
            expect(item, `${kind} for ${agent.id}`).toBeTruthy();
            return item!;
        };
        const review = (agent: Agent, id: string, verdict: string) => call(agent, "PUT", `/agent-runtime/tasks/${id}`, { review: { ref: ref(), verdict, envelope: envelope(verdict) } });
        const order = (await call(secretary, "POST", "/agent-runtime/tasks", { ref: ref(), kind: "WORK", ownerAgentId: pm.id, projectId: checkoutId, content: envelope("order") })).body;
        const atPm = await one(pm);
        const item = (await call(pm, "POST", "/agent-runtime/tasks", { ref: ref(), kind: "WORK", ownerAgentId: engineer.id, parentId: order.id, projectId: checkoutId, content: envelope("item") })).body;
        await call(pm, "PUT", `/agent-runtime/tasks/${order.id}`, { leaseToken: atPm.leaseToken, waitOn: [item.id] });

        for (const expected of [{ status: "READY", reopens: 1 }, { status: "READY", reopens: 2 }, { status: "READY", reopens: 3 }, { status: "FAILED", reopens: 4, reason: "reopened-too-often" }]) {
            const atEngineer = await one(engineer);
            await call(engineer, "PUT", `/agent-runtime/tasks/${item.id}`, { leaseToken: atEngineer.leaseToken, status: "REVIEW", handIn: { ref: ref(), envelope: envelope("evidence") } });
            const reviewItem = await one(pm, "REVIEW");
            expect((await review(pm, item.id, "REOPEN")).body).toMatchObject(expected);
            await call(pm, "POST", "/agent-runtime/inbox/ack", { leaseToken: reviewItem.leaseToken });
        }
        //-- the order wakes: its giver decides what comes next
        expect((await one(pm)).task).toMatchObject({ id: order.id, waitingOn: [] });
    });

    test("the PM sees how busy each engineer is and how their past work went", async () => {
        const member = async (agent: Agent) => (await call(pm, "GET", "/agent-runtime/team")).body.members.find((item: { id: string }) => item.id === agent.id);
        //-- Minh: SSO accepted at once, the utils item after one reopen, one item failed in the rules test
        expect(await member(engineer)).toMatchObject({
            skills: expect.arrayContaining(["task-protocol"]),
            workload: { ready: 0, inProgress: 0, waiting: 0, inReview: 0 },
            record: { done: 2, firstTime: 1, reopens: 1, failed: 1 },
        });
        const deadline = Date.now() + 3 * 86400_000;
        await call(pm, "POST", "/agent-runtime/tasks", { ref: ref(), kind: "WORK", ownerAgentId: teammate.id, projectId: checkoutId, deadline, content: envelope("next") });
        await call(pm, "POST", "/agent-runtime/tasks", { ref: ref(), kind: "WORK", ownerAgentId: teammate.id, projectId: checkoutId, deadline: deadline + 86400_000, content: envelope("after") });
        expect((await member(teammate)).workload).toMatchObject({ ready: 2, nextDeadline: deadline });
    });

    test("a hand-in's files are for the task's chain only: the receiver, its PM and the secretary above", async () => {
        const order = (await call(secretary, "POST", "/agent-runtime/tasks", { ref: ref(), kind: "WORK", ownerAgentId: pm.id, projectId: checkoutId, content: envelope("order") })).body;
        const item = (await call(pm, "POST", "/agent-runtime/tasks", { ref: ref(), kind: "WORK", ownerAgentId: engineer.id, parentId: order.id, projectId: checkoutId, content: envelope("item") })).body;
        const objectKey = `tasks/${item.id}/${ref()}`;
        const url = (agent: Agent, key = objectKey) => call(agent, "POST", `/agent-runtime/tasks/${item.id}/file-url`, { objectKey: key });
        //-- the chain gets a short-lived read link; everyone else is refused
        for (const agent of [engineer, pm, secretary]) expect((await url(agent)).body).toMatchObject({ url: expect.any(String), expiresAt: expect.any(Number) });
        for (const agent of [teammate, outsider]) expect((await url(agent)).status).toBe(403);
        expect((await url(pm, `tasks/${order.id}/${ref()}`)).status).toBe(422);
        expect((await url(pm, "ops/1.jsonl")).status).toBe(422);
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
