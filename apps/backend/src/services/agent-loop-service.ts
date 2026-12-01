import { createHash, randomBytes } from "node:crypto";

import { Register } from "@clairejs/core";
import { AbstractDbAdapter, type ITransaction } from "@clairejs/orm";
import { AbstractService, type HttpRequest } from "@clairejs/server";

import {
    Agent,
    AgentStatus,
    chatThread,
    type CreateTaskBody,
    InboxItemKind,
    type InboxItem,
    InboxLease,
    type InboxReceiveBody,
    OPEN_TASK_STATUSES,
    Project,
    RelayMessage,
    Role,
    type RuntimeMessage,
    type RuntimeTask,
    type SendChatBody,
    type SendMessageBody,
    Task,
    TaskKind,
    TaskStatus,
    Tenant,
    type UpdateTaskBody,
} from "common";

import { Errors } from "../utils/errors";
import { AgentQueueService } from "./agent-queue-service";
import { type Clearable, clearable } from "./project-service";
import { SessionService } from "./session-service";

//-- The platform side of the agent loop (design/agent-runtime-design.md §2–§4, agent-runtime-plan.md §9): tasks that
//-- are never lost, the relay, and the per-agent inbox with fenced leases. Content is always an envelope; the platform
//-- only moves it and keeps the structure.

const DEFAULT_LEASE_SECONDS = 300;
const REQUEUE_AFTER_MS = 12 * 24 * 3600 * 1000; //-- SQS keeps messages 14 days: a waiting READY task gets a fresh pointer
const AGENT_OWNED = [TaskKind.WORK, TaskKind.QUESTION];
const PERSON_OWNED = [TaskKind.DECISION, TaskKind.HELP];

const newToken = () => randomBytes(24).toString("base64url");
//-- FIFO group: one item in flight per thread or task
const groupOf = (key: string) => createHash("sha256").update(key).digest("hex").slice(0, 64);

export interface AgentCaller {
    agent: Agent;
    tenant: Tenant;
}

export const taskInfo = (task: Task): RuntimeTask => ({
    id: task.id,
    ref: task.ref,
    kind: task.kind,
    status: task.status,
    ...(task.projectId && { projectId: task.projectId }),
    ...(task.ownerAgentId && { ownerAgentId: task.ownerAgentId }),
    ...(task.ownerUserId && { ownerUserId: task.ownerUserId }),
    ...(task.createdByAgentId && { createdByAgentId: task.createdByAgentId }),
    ...(task.createdByUserId && { createdByUserId: task.createdByUserId }),
    ...(task.parentId && { parentId: task.parentId }),
    waitingOn: task.waitingOn || [],
    content: task.content,
    ...(task.progress && { progress: task.progress }),
    ...(task.outputs && { outputs: task.outputs }),
    ...(task.reason && { reason: task.reason }),
    attempts: task.attempts,
    ...(task.deadline && { deadline: task.deadline }),
    createdAt: task.createdAt,
});

export const messageInfo = (message: RelayMessage): RuntimeMessage => ({
    id: message.id,
    threadKey: message.threadKey,
    ...(message.fromAgentId && { fromAgentId: message.fromAgentId }),
    ...(message.fromUserId && { fromUserId: message.fromUserId }),
    toAgentIds: message.toAgentIds,
    ...(message.toUserIds?.length && { toUserIds: message.toUserIds }),
    ...(message.projectId && { projectId: message.projectId }),
    ...(message.taskId && { taskId: message.taskId }),
    dedupeKey: message.dedupeKey || message.id,
    envelope: message.envelope,
    createdAt: message.createdAt,
});

@Register()
export class AgentLoopService extends AbstractService {
    constructor(
        protected readonly db: AbstractDbAdapter,
        private readonly queues: AgentQueueService,
        private readonly sessionService: SessionService,
    ) {
        super(db);
    }

    //-- the calling agent: its session, still on the computer the session was issued for
    async caller(req: HttpRequest): Promise<AgentCaller> {
        const session = this.sessionService.getAgentFromRequest(req);
        const [agent, tenant] = await Promise.all([this.db.use(Agent).getOne({ _eq: { id: session.agentId, tenantId: session.tenantId } }), this.db.use(Tenant).getById(session.tenantId)]);
        if (!agent || agent.status === AgentStatus.DELETED || agent.computerId !== session.computerId || !tenant || tenant.suspended) {
            throw Errors.ACCESS_DENIED();
        }
        return { agent, tenant };
    }

    private async teammates(tenantId: string, ids: string[], tx?: ITransaction) {
        const unique = [...new Set(ids)];
        const agents = unique.length ? await this.db.use(Agent, tx).getByIds(unique, { projection: ["id", "tenantId", "status"] }) : [];
        if (agents.length !== unique.length || agents.some((agent) => agent.tenantId !== tenantId || agent.status === AgentStatus.DELETED)) {
            throw Errors.NOT_FOUND("Agent not found");
        }
        return unique;
    }

    private async requireProject(tenantId: string, projectId: string | undefined, tx?: ITransaction) {
        if (!projectId) return;
        const project = await this.db.use(Project, tx).getById(projectId).catch(() => undefined);
        if (!project || project.tenantId !== tenantId) throw Errors.NOT_FOUND("Project not found");
    }

    private async requireTask(tenantId: string, id: string, tx?: ITransaction) {
        const task = await this.db.use(Task, tx).getById(id).catch(() => undefined);
        if (!task || task.tenantId !== tenantId) throw Errors.NOT_FOUND("Task not found");
        return task;
    }

    //-- tasks --------------------------------------------------------------------------------------------------------

    //-- a pointer on the owner's queue; a pointer for a task that is no longer ready is dropped when received
    async enqueue(task: Pick<Task, "id" | "ownerAgentId" | "status">, tx?: ITransaction) {
        if (!task.ownerAgentId || task.status !== TaskStatus.READY) return;
        const now = Date.now();
        await this.queues.send(task.ownerAgentId, { kind: InboxItemKind.TASK, id: task.id }, groupOf(task.id), `${task.id}-${now}`);
        await this.db.use(Task, tx).updateById(task.id, { queuedAt: now });
    }

    //-- the inbox pointer held under a task's lease is done with: delete it so it doesn't come back
    private async releaseLease(leaseToken: string | undefined, tx?: ITransaction) {
        if (!leaseToken) return;
        const lease = await this.db.use(InboxLease, tx).getOne({ _eq: { leaseToken } });
        if (!lease) return;
        await this.queues.delete(lease.agentId, lease.receiptHandle).catch(() => undefined);
        await this.db.use(InboxLease, tx).deleteById(lease.id);
    }

    async createTask({ agent, tenant }: AgentCaller, body: CreateTaskBody, tx: ITransaction) {
        if (!/^[A-Za-z0-9_-]{16,32}$/.test(body.ref)) throw Errors.BAD_USER_INPUT("A task ref is 16–32 base64url characters");
        if (await this.db.use(Task, tx).getOne({ _eq: { ref: body.ref } }, { projection: ["id"] })) throw Errors.BAD_USER_INPUT("That task ref is taken");
        await this.requireProject(tenant.id, body.projectId, tx);
        if (body.parentId) await this.requireTask(tenant.id, body.parentId, tx);

        const forAgent = AGENT_OWNED.includes(body.kind);
        if (forAgent) {
            if (!body.ownerAgentId) throw Errors.BAD_USER_INPUT("Work and questions go to an agent");
            await this.teammates(tenant.id, [body.ownerAgentId], tx);
        }
        await this.requireChain(agent, body, tx);
        //-- a decision or help request goes to a person: the owner unless another member is named (members later)
        const ownerUserId = PERSON_OWNED.includes(body.kind) ? tenant.ownerId : undefined;

        const task = await this.db.use(Task, tx).createOne({
            tenantId: tenant.id,
            ref: body.ref,
            kind: body.kind,
            status: TaskStatus.READY,
            ...(forAgent ? { ownerAgentId: body.ownerAgentId } : { ownerUserId }),
            createdByAgentId: agent.id,
            ...(body.projectId && { projectId: body.projectId }),
            ...(body.parentId && { parentId: body.parentId }),
            ...(body.deadline && { deadline: body.deadline }),
            content: body.content,
            attempts: 0,
        });

        //-- asking: the asker's task waits on this one and gives its lease back (design §4)
        if (body.blocks) {
            const asking = await this.requireTask(tenant.id, body.blocks.taskId, tx);
            if (asking.ownerAgentId !== agent.id || asking.status !== TaskStatus.IN_PROGRESS || asking.leaseToken !== body.blocks.leaseToken) {
                throw Errors.BAD_USER_INPUT("Only the task you hold can wait on a new one");
            }
            await this.db.use(Task, tx).updateById(
                asking.id,
                clearable<Task>({ status: forAgent ? TaskStatus.WAITING : TaskStatus.BLOCKED, waitingOn: [...(asking.waitingOn || []), task.id], leaseToken: null, leaseUntil: null }),
            );
            await this.releaseLease(asking.leaseToken, tx);
        }

        await this.enqueue(task, tx);
        return taskInfo(task);
    }

    //-- Who may give whom what (design/agent-runtime-design.md §4: escalation only goes up, nobody skips levels):
    //--   work      PM → an engineer on a project that PM manages (the project named, or any shared one)
    //--   question  one level up: engineer → the PM of a project it is on; PM → the company's secretary
    //--   decision  the secretary only (it brings decisions to the people)
    //--   help      any agent (a captcha or a phone code can stop anyone)
    private async requireChain(agent: Agent, body: CreateTaskBody, tx: ITransaction) {
        const refuse = (why: string) => Errors.TASK_NOT_ALLOWED(why);
        if (body.kind === TaskKind.HELP) return;
        if (body.kind === TaskKind.DECISION) {
            if (agent.role !== Role.SECRETARY) throw refuse("Decisions for people go through the secretary: ask your PM");
            return;
        }

        const owner = await this.db.use(Agent, tx).getById(body.ownerAgentId!, { projection: ["id", "role"] });
        if (!owner) throw Errors.NOT_FOUND("Agent not found");
        const projects = (await this.db.use(Project, tx).getRecords({ _eq: { tenantId: agent.tenantId } }, { projection: ["id", "pmId", "engineerIds"] })).filter(
            (project) => !body.projectId || project.id === body.projectId,
        );
        const manages = (pm: string, engineer: string) => projects.some((project) => project.pmId === pm && (project.engineerIds || []).includes(engineer));

        if (body.kind === TaskKind.WORK) {
            if (agent.role !== Role.PROJECT_MANAGER || owner.role !== Role.ENGINEER || !manages(agent.id, owner.id)) {
                throw refuse("Work goes from a project's PM to an engineer on that project");
            }
            return;
        }
        //-- a question
        const up =
            (agent.role === Role.ENGINEER && owner.role === Role.PROJECT_MANAGER && manages(owner.id, agent.id)) ||
            (agent.role === Role.PROJECT_MANAGER && owner.role === Role.SECRETARY);
        if (!up) throw refuse("Questions go one level up: an engineer asks its PM, a PM asks the secretary");
    }

    //-- The owner (holding the lease) records progress and hands the task in; "done" is never its own call: the creator
    //-- accepts it (or reopens it). A finished task wakes the tasks waiting on it.
    async updateTask({ agent, tenant }: AgentCaller, id: string, body: UpdateTaskBody, tx: ITransaction) {
        const task = await this.requireTask(tenant.id, id, tx);
        const now = Date.now();
        const update: Clearable<Task> = {};

        if (body.leaseToken) {
            if (task.ownerAgentId !== agent.id || task.status !== TaskStatus.IN_PROGRESS || task.leaseToken !== body.leaseToken || (task.leaseUntil ?? 0) < now) {
                throw Errors.ACCESS_DENIED("This lease has ended: receive the task again");
            }
            if (body.progress) update.progress = body.progress;
            if (body.outputs) update.outputs = body.outputs;
            if (body.status && body.status !== TaskStatus.IN_PROGRESS) {
                if (![TaskStatus.REVIEW, TaskStatus.FAILED, TaskStatus.READY].includes(body.status)) {
                    throw Errors.BAD_USER_INPUT("The owner hands a task in for review, gives it back, or fails it");
                }
                Object.assign(update, { status: body.status, leaseToken: null, leaseUntil: null, ...(body.reason && { reason: body.reason }) });
                if (body.status === TaskStatus.FAILED) update.doneAt = now;
            }
        } else {
            if (task.createdByAgentId !== agent.id) throw Errors.ACCESS_DENIED("Only the task's creator accepts or reopens it");
            if (task.status !== TaskStatus.REVIEW || (body.status !== TaskStatus.DONE && body.status !== TaskStatus.READY)) {
                throw Errors.BAD_USER_INPUT("The creator accepts a task in review, or reopens it");
            }
            Object.assign(update, { status: body.status, ...(body.status === TaskStatus.DONE && { doneAt: now }), ...(body.reason && { reason: body.reason }) });
        }

        await this.db.use(Task, tx).updateById(task.id, clearable<Task>(update));
        const updated: Task = { ...task, ...clearable<Task>(update) };
        if (task.status === TaskStatus.IN_PROGRESS && updated.status !== TaskStatus.IN_PROGRESS) await this.releaseLease(task.leaseToken, tx);
        if (updated.status === TaskStatus.READY) await this.enqueue(updated, tx);
        if (updated.status === TaskStatus.DONE || updated.status === TaskStatus.FAILED) await this.wakeDependents(updated, tx);
        return taskInfo(updated);
    }

    private async wakeDependents(done: Task, tx: ITransaction) {
        const waiting = await this.db.use(Task, tx).getRecords({ _and: [{ _in: { waitingOn: [done.id] } }, { _in: { status: [TaskStatus.WAITING, TaskStatus.BLOCKED] } }] });
        for (const task of waiting) {
            const waitingOn = (task.waitingOn || []).filter((item) => item !== done.id);
            const ready = !waitingOn.length;
            await this.db.use(Task, tx).updateById(task.id, { waitingOn, ...(ready && { status: TaskStatus.READY }) });
            if (ready) await this.enqueue({ ...task, status: TaskStatus.READY }, tx);
        }
    }

    async getTask({ tenant }: AgentCaller, id: string) {
        return taskInfo(await this.requireTask(tenant.id, id));
    }

    //-- the sweeper: expired leases come back as ready; ready tasks get a fresh pointer before SQS forgets the old one
    async sweep(now = Date.now()) {
        const expired = await this.db.use(Task).getRecords({ _and: [{ _eq: { status: TaskStatus.IN_PROGRESS } }, { _lt: { leaseUntil: now } }] }, { limit: 200 });
        for (const task of expired) {
            const reset = await this.db.use(Task).updateOne({ _eq: { id: task.id, status: TaskStatus.IN_PROGRESS, leaseToken: task.leaseToken } }, clearable<Task>({ status: TaskStatus.READY, leaseToken: null, leaseUntil: null }), ["id"]);
            if (reset) await this.enqueue({ ...task, status: TaskStatus.READY });
        }
        const stale = await this.db
            .use(Task)
            .getRecords({ _and: [{ _eq: { status: TaskStatus.READY } }, { _or: [{ _eq: { queuedAt: undefined } }, { _lt: { queuedAt: now - REQUEUE_AFTER_MS } }] }] }, { limit: 200 });
        for (const task of stale) await this.enqueue(task);
        await this.db.use(InboxLease).deleteMany({ _lt: { leaseUntil: now - 24 * 3600 * 1000 } });
        return { expired: expired.length, requeued: stale.length };
    }

    //-- the relay -----------------------------------------------------------------------------------------------------

    async send({ agent, tenant }: AgentCaller, body: SendMessageBody, tx: ITransaction) {
        const recipients = await this.teammates(tenant.id, body.toAgentIds, tx);
        //-- the owner is reached on the agent's own console thread only (the console reads it; no queue)
        if (body.toOwner && body.threadKey !== chatThread(agent.id)) throw Errors.BAD_USER_INPUT("The owner is reached on your console thread");
        if (!recipients.length && !body.toOwner) throw Errors.BAD_USER_INPUT("A message needs a recipient");
        await this.requireProject(tenant.id, body.projectId, tx);
        if (body.taskId) await this.requireTask(tenant.id, body.taskId, tx);

        //-- the outbox key: sending again is the same message, and isn't delivered twice
        const existing = await this.db.use(RelayMessage, tx).getOne({ _eq: { tenantId: tenant.id, dedupeKey: body.dedupeKey } }, { projection: ["id"] });
        if (existing) return { id: existing.id };

        const message = await this.db.use(RelayMessage, tx).createOne({
            tenantId: tenant.id,
            threadKey: body.threadKey,
            fromAgentId: agent.id,
            toAgentIds: recipients,
            ...(body.toOwner && { toUserIds: [tenant.ownerId] }),
            ...(body.projectId && { projectId: body.projectId }),
            ...(body.taskId && { taskId: body.taskId }),
            dedupeKey: body.dedupeKey,
            envelope: body.envelope,
        });
        for (const recipient of recipients) {
            await this.queues.send(recipient, { kind: InboxItemKind.MESSAGE, id: message.id }, groupOf(`${tenant.id}/${body.threadKey}`), message.id);
        }
        return { id: message.id };
    }

    //-- the console's chat with an agent --------------------------------------------------------------------------------

    async requireChatAgent(tenantId: string, agentId: string) {
        const agent = await this.db.use(Agent).getById(agentId).catch(() => undefined);
        if (!agent || agent.tenantId !== tenantId || agent.status === AgentStatus.DELETED) throw Errors.NOT_FOUND("Agent not found");
        return agent;
    }

    async chatHistory(tenantId: string, agentId: string) {
        await this.requireChatAgent(tenantId, agentId);
        const messages = await this.db.use(RelayMessage).getRecords({ _eq: { tenantId, threadKey: chatThread(agentId) } }, { order: [{ createdAt: "desc" }], limit: 100 });
        return messages.reverse().map(messageInfo);
    }

    //-- the owner writes to the agent: one relay message, a pointer on the agent's queue
    async sendFromOwner(tenantId: string, userId: string, agentId: string, body: SendChatBody, tx: ITransaction) {
        await this.requireChatAgent(tenantId, agentId);
        const existing = await this.db.use(RelayMessage, tx).getOne({ _eq: { tenantId, dedupeKey: body.dedupeKey } });
        if (existing) return messageInfo(existing);
        const threadKey = chatThread(agentId);
        const message = await this.db.use(RelayMessage, tx).createOne({ tenantId, threadKey, fromUserId: userId, toAgentIds: [agentId], dedupeKey: body.dedupeKey, envelope: body.envelope });
        await this.queues.send(agentId, { kind: InboxItemKind.MESSAGE, id: message.id }, groupOf(`${tenantId}/${threadKey}`), message.id);
        return messageInfo(message);
    }

    //-- the inbox ------------------------------------------------------------------------------------------------------

    //-- Up to `max` items with their content inline. A task is leased with the same token as its inbox item, so the
    //-- lease that moves the task is the one that holds the pointer. Stale pointers (a task no longer ready, a message
    //-- not for this agent) are dropped.
    async receive({ agent, tenant }: AgentCaller, body: InboxReceiveBody): Promise<InboxItem[]> {
        const leaseSeconds = body.leaseSeconds ?? DEFAULT_LEASE_SECONDS;
        const pointers = await this.queues.receive(agent.id, body.max ?? 10, body.waitSeconds ?? 0, leaseSeconds);
        const items: InboxItem[] = [];

        for (const pointer of pointers) {
            const now = Date.now();
            const leaseToken = newToken();
            const leaseUntil = now + leaseSeconds * 1000;
            const drop = () => this.queues.delete(agent.id, pointer.receiptHandle).catch(() => undefined);

            let item: Pick<InboxItem, "task" | "message"> | undefined;
            if (pointer.kind === InboxItemKind.TASK) {
                const task = await this.db.use(Task).getById(pointer.id).catch(() => undefined);
                if (!task || task.tenantId !== tenant.id || task.ownerAgentId !== agent.id || !OPEN_TASK_STATUSES.includes(task.status)) {
                    await drop();
                    continue;
                }
                const claimable = task.status === TaskStatus.READY || (task.status === TaskStatus.IN_PROGRESS && (task.leaseUntil ?? 0) < now);
                if (!claimable) {
                    //-- waiting, in review, or held under a live lease: this pointer is not needed
                    if (task.status !== TaskStatus.IN_PROGRESS) await drop();
                    continue;
                }
                const claimed = await this.db
                    .use(Task)
                    .updateOne({ _eq: { id: task.id, status: task.status, ...(task.leaseToken && { leaseToken: task.leaseToken }) } }, { status: TaskStatus.IN_PROGRESS, leaseToken, leaseUntil, attempts: task.attempts + 1 }, ["id"]);
                if (!claimed) continue;
                item = { task: taskInfo({ ...task, status: TaskStatus.IN_PROGRESS, attempts: task.attempts + 1 }) };
            } else {
                const message = await this.db.use(RelayMessage).getById(pointer.id).catch(() => undefined);
                if (!message || message.tenantId !== tenant.id || !message.toAgentIds.includes(agent.id)) {
                    await drop();
                    continue;
                }
                item = { message: messageInfo(message) };
            }

            //-- a new lease on the same item replaces the old one: its token stops working (fencing)
            await this.db.use(InboxLease).deleteMany({ _eq: { agentId: agent.id, kind: pointer.kind, itemId: pointer.id } });
            await this.db.use(InboxLease).createOne({ tenantId: tenant.id, agentId: agent.id, kind: pointer.kind, itemId: pointer.id, receiptHandle: pointer.receiptHandle, leaseToken, leaseUntil, receiveCount: pointer.receiveCount });
            items.push({ leaseToken, leaseUntil, kind: pointer.kind, id: pointer.id, receiveCount: pointer.receiveCount, ...item });
        }
        return items;
    }

    private async liveLease(agent: Agent, leaseToken: string) {
        const lease = await this.db.use(InboxLease).getOne({ _eq: { leaseToken } });
        if (!lease || lease.agentId !== agent.id || lease.leaseUntil < Date.now()) {
            throw Errors.ACCESS_DENIED("This lease has ended: receive the item again");
        }
        return lease;
    }

    async extend({ agent }: AgentCaller, leaseToken: string, leaseSeconds = DEFAULT_LEASE_SECONDS) {
        const lease = await this.liveLease(agent, leaseToken);
        const leaseUntil = Date.now() + leaseSeconds * 1000;
        await this.queues.extend(agent.id, lease.receiptHandle, leaseSeconds);
        await this.db.use(InboxLease).updateById(lease.id, { leaseUntil });
        if (lease.kind === InboxItemKind.TASK) {
            await this.db.use(Task).updateOne({ _eq: { id: lease.itemId, leaseToken, status: TaskStatus.IN_PROGRESS } }, { leaseUntil }, ["id"]);
        }
        return { leaseUntil };
    }

    //-- Done with the item. A task still held under this lease goes back to ready (the agent gave it up); a task the
    //-- agent already handed in released its pointer then.
    async ack({ agent }: AgentCaller, leaseToken: string) {
        const lease = await this.liveLease(agent, leaseToken);
        await this.queues.delete(agent.id, lease.receiptHandle).catch(() => undefined);
        await this.db.use(InboxLease).deleteById(lease.id);
        await this.db.use(Agent).updateById(agent.id, { lastActiveAt: Date.now() });
        if (lease.kind === InboxItemKind.TASK) {
            const released = await this.db
                .use(Task)
                .updateOne({ _eq: { id: lease.itemId, leaseToken, status: TaskStatus.IN_PROGRESS } }, clearable<Task>({ status: TaskStatus.READY, leaseToken: null, leaseUntil: null }), ["id"]);
            if (released) await this.enqueue({ id: lease.itemId, ownerAgentId: agent.id, status: TaskStatus.READY });
        }
    }
}
