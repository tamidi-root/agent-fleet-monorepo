import { createHash, randomBytes } from "node:crypto";

import { AbstractLogger, Register } from "@clairejs/core";
import { AbstractDbAdapter, type ITransaction } from "@clairejs/orm";
import { AbstractService, type HttpRequest } from "@clairejs/server";

import {
    Agent,
    AgentJob,
    AgentStatus,
    Attention,
    AttentionKind,
    BUDGET_CAP_REASON,
    INSTALL_MAX_PACKAGES,
    INSTALL_PACKAGE,
    AttentionState,
    CHAT_OBJECT_KEY,
    CHAT_PAGE_SIZE,
    chatThread,
    teamProjectOf,
    MESSAGE_FILES_MAX,
    type CreateTaskBody,
    InboxDelivery,
    InboxItemKind,
    type InboxItem,
    InboxLease,
    type InboxReceiveBody,
    OPEN_TASK_STATUSES,
    Project,
    type GiveTaskBody,
    type OutsideGiver,
    RelayMessage,
    ReviewVerdict,
    Role,
    cleanTag,
    cleanTags,
    PROJECT_TAGS_MAX,
    type TagTaskBody,
    type TaskGiverBody,
    TenantMember,
    TASK_TAGS_MAX,
    type RuntimeMessage,
    type RuntimeTask,
    type RuntimeTaskEvent,
    type RuntimeTrackRecord,
    type RuntimeWorkload,
    type SendChatBody,
    type SendMessageBody,
    Task,
    taskFileKey,
    TaskEvent,
    TaskEventType,
    TaskKind,
    TaskLevel,
    type TaskReviewBody,
    type TaskPage,
    type TaskPageQuery,
    MARKABLE_STATUSES,
    NO_PROJECT,
    TASKS_PER_PAGE,
    TaskStatus,
    Tenant,
    GiverProvider,
    type AddToTaskBody,
    type UpdateTaskBody,
    RealtimeEventType,
    WORK_PROJECT_HEADER,
} from "common";

import { RealtimeEventService } from "./realtime/realtime-event-service";
import { Errors } from "../utils/errors";
import { endTaskJobs } from "./agent-job-service";
import { AgentQueueService } from "./agent-queue-service";
import { AgentSpaceService } from "./agent-space-service";
import { type Clearable, clearable, isMember } from "./project-service";
import { reachProblem, taskReachProblem } from "./project-reach";
import { SessionService } from "./session-service";

//-- reopens an agent may give one task before it fails (design/task-loop-plan.md §5)
const MAX_REOPENS = 3;
//-- an item an agent hasn't acknowledged gets a fresh pointer this often (one lost to a failed send, a crash or the
//-- dead letters); duplicates are dropped when received. Given up only after a week, and logged.
const REDELIVER_AFTER_MS = 10 * 60 * 1000;
//-- a just-written row's pointer is still being sent after its commit: the sweeper leaves it alone this long
const REDELIVER_GRACE_MS = 60 * 1000;
const DELIVERY_GIVE_UP_MS = 7 * 24 * 3600 * 1000;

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
    tags: task.tags || [],
    ref: task.ref,
    kind: task.kind,
    status: task.status,
    ...(task.projectId && { projectId: task.projectId }),
    ...(task.ownerAgentId && { ownerAgentId: task.ownerAgentId }),
    ...(task.ownerUserId && { ownerUserId: task.ownerUserId }),
    ...(task.createdByAgentId && { createdByAgentId: task.createdByAgentId }),
    ...(task.createdByUserId && { createdByUserId: task.createdByUserId }),
    ...(task.slackThread && { slackThread: task.slackThread }),
    ...(task.larkThread && { larkThread: task.larkThread }),
    ...(task.telegramThread && { telegramThread: task.telegramThread }),
    ...(task.googleChatThread && { googleChatThread: task.googleChatThread }),
    ...(task.giver && { giver: task.giver }),
    ...(task.parentId && { parentId: task.parentId }),
    waitingOn: task.waitingOn || [],
    content: task.content,
    ...(task.progress && { progress: task.progress }),
    ...(task.outputs && { outputs: task.outputs }),
    ...(task.reason && { reason: task.reason }),
    attempts: task.attempts,
    ...(task.deadline && { deadline: task.deadline }),
    ...(task.level && { level: task.level }),
    ...(task.estimate && { estimate: task.estimate }),
    reopens: task.reopens || 0,
    ...(task.handedInAt && { handedInAt: task.handedInAt }),
    ...(task.fromMessageId && { fromMessageId: task.fromMessageId }),
    ...(task.doneAt && { doneAt: task.doneAt }),
    createdAt: task.createdAt,
});

export const eventInfo = (event: TaskEvent): RuntimeTaskEvent => ({
    id: event.id,
    taskId: event.taskId,
    ref: event.ref,
    type: event.type,
    ...(event.byAgentId && { byAgentId: event.byAgentId }),
    ...(event.byUserId && { byUserId: event.byUserId }),
    ...(event.verdict && { verdict: event.verdict }),
    ...(event.estimate && { estimate: event.estimate }),
    ...(event.envelope && { envelope: event.envelope }),
    createdAt: event.createdAt,
});

const REF = /^[A-Za-z0-9_-]{16,32}$/;
//-- the most rows one relay/since read returns (the rest on the next read, after the last one's time)
const RELAY_SINCE_LIMIT = 50;
const isConsoleThread = (threadKey: string) => threadKey.startsWith(chatThread(""));
const CLOSED = [TaskStatus.DONE, TaskStatus.FAILED, TaskStatus.CANCELLED];
//-- what the tenant owner may close by hand (Mark as), and as what
const MARKABLE_FROM = [TaskStatus.REVIEW, TaskStatus.BLOCKED, TaskStatus.FAILED];
//-- the chat apps a giver's word may come from (the agent's runtime proves the sender there)
const GIVERS_WORD_PROVIDERS = ["slack", "lark", "telegram", "gchat"];

//-- the level of a piece of work, from the giver's and receiver's roles (design/task-loop-plan.md §2–§3)
const levelOf = (giver: Role | "OWNER", receiver: Role) => {
    if (giver === "OWNER" && receiver === Role.SECRETARY) return TaskLevel.REQUEST;
    if ((giver === "OWNER" || giver === Role.SECRETARY) && receiver === Role.PROJECT_MANAGER) return TaskLevel.ORDER;
    if (giver === Role.PROJECT_MANAGER && receiver === Role.ENGINEER) return TaskLevel.WORK_ITEM;
    return undefined;
};

export const messageInfo = (message: RelayMessage): RuntimeMessage => ({
    id: message.id,
    threadKey: message.threadKey,
    ...(message.fromAgentId && { fromAgentId: message.fromAgentId }),
    ...(message.fromUserId && { fromUserId: message.fromUserId }),
    toAgentIds: message.toAgentIds,
    ...(message.toUserIds?.length && { toUserIds: message.toUserIds }),
    ...(message.projectId && { projectId: message.projectId }),
    ...(message.mentionAgentIds?.length && { mentionAgentIds: message.mentionAgentIds }),
    ...(message.taskId && { taskId: message.taskId }),
    dedupeKey: message.dedupeKey || message.id,
    envelope: message.envelope,
    createdAt: message.createdAt,
});

//-- the most of a project's tasks the console's board shows (newest first)

@Register()
export class AgentLoopService extends AbstractService {
    constructor(
        protected readonly db: AbstractDbAdapter,
        private readonly queues: AgentQueueService,
        private readonly sessionService: SessionService,
        private readonly space: AgentSpaceService,
        private readonly realtime: RealtimeEventService,
        private readonly logger: AbstractLogger,
    ) {
        super(db);
    }

    //-- the consoles showing this task's receiver or giver refetch their task lists (after the commit)
    private async tasksChanged(task: Pick<Task, "tenantId" | "ownerAgentId" | "createdByAgentId">, tx?: ITransaction) {
        for (const agentId of new Set([task.ownerAgentId, task.createdByAgentId].filter((id): id is string => !!id))) {
            await this.realtime.publish(task.tenantId, RealtimeEventType.TASKS, { agentId, tx });
        }
    }

    //-- the calling agent: its session, still on the computer the session was issued for
    async caller(req: HttpRequest): Promise<AgentCaller> {
        const session = this.sessionService.getAgentFromRequest(req);
        const [agent, tenant] = await Promise.all([this.db.use(Agent).getOne({ _eq: { id: session.agentId, tenantId: session.tenantId } }), this.db.use(Tenant).getById(session.tenantId)]);
        if (!agent || agent.status === AgentStatus.DELETED || agent.computerId !== session.computerId || !tenant || tenant.suspended) {
            throw Errors.ACCESS_DENIED();
        }
        //-- an overdue bill stops agents (not ACCESS_DENIED: they keep their session and wait until it's paid)
        if (tenant.restrictedAt) {
            throw Errors.BILL_OVERDUE("The company's bill is overdue: work is paused until it's paid");
        }
        return { agent, tenant };
    }

    //-- The project of the work a platform tool is called for (the runtime sends it in WORK_PROJECT_HEADER): tools then
    //-- answer only within it (design/multi-project-plan.md §3). None: not called for a project's work.
    async workProject(req: HttpRequest, { agent, tenant }: AgentCaller) {
        const projectId = String(req.headers[WORK_PROJECT_HEADER] || "").trim();
        if (!projectId) return undefined;
        const project = await this.requireProject(tenant.id, projectId);
        if (!project || (agent.role !== Role.SECRETARY && !isMember(project, agent.id))) throw Errors.ACCESS_DENIED("You are not on that project");
        return project.id;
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
        if (!projectId) return undefined;
        const project = await this.db.use(Project, tx).getById(projectId).catch(() => undefined);
        if (!project || project.tenantId !== tenantId) throw Errors.NOT_FOUND("Project not found");
        return project;
    }

    //-- What an agent knows of a project goes only to agents on it (project-reach.ts)
    private async requireReach(tenantId: string, sender: Pick<Agent, "id" | "name" | "role">, recipientIds: string[], projectId: string | undefined, tx?: ITransaction) {
        if (!recipientIds.length) return;
        const recipients = await this.db.use(Agent, tx).getByIds(recipientIds, { projection: ["id", "name", "role"] });
        const projects = await this.db.use(Project, tx).getRecords({ _eq: { tenantId } }, { projection: ["id", "name", "pmId", "engineerIds"] });
        const problem = reachProblem(sender, recipients, projects, projectId);
        if (problem) throw problem.kind === "missing" ? Errors.NOT_FOUND(problem.message) : problem.kind === "outside" ? Errors.ACCESS_DENIED(problem.message) : Errors.BAD_USER_INPUT(problem.message);
    }

    //-- A task between agents: with a project, the giver and the holder are on it; without one, it goes only up or
    //-- down the chain outside projects (the secretary and the PMs), never to an engineer.
    private async requireTaskReach(tenantId: string, giver: Agent, holderId: string, projectId: string | undefined, tx?: ITransaction) {
        if (projectId) return await this.requireReach(tenantId, giver, [holderId], projectId, tx);
        const holder = await this.db.use(Agent, tx).getById(holderId, { projection: ["id", "name", "role"] });
        const problem = holder && taskReachProblem(giver, holder);
        if (problem) throw Errors.BAD_USER_INPUT(problem.message);
    }

    //-- Tags only on a project's tasks, from its PM or the secretary (who decide the project's features); a tag the
    //-- project doesn't have yet joins its features. Returns the tags, cleaned.
    private async projectTags(agent: Agent, tenantId: string, projectId: string | undefined, values: string[], tx: ITransaction) {
        if (!projectId) throw Errors.BAD_USER_INPUT("Only a project's tasks have tags");
        const project = await this.db.use(Project, tx).getById(projectId).catch(() => undefined);
        if (!project || project.tenantId !== tenantId) throw Errors.NOT_FOUND("Project not found");
        if (agent.role !== Role.SECRETARY && project.pmId !== agent.id) throw Errors.ACCESS_DENIED("Only the project's PM and the secretary tag its tasks");
        const tags = cleanTags(values, TASK_TAGS_MAX);
        const known = project.tags || [];
        const added = tags.filter((tag) => !known.includes(tag));
        if (added.length) {
            if (known.length + added.length > PROJECT_TAGS_MAX) throw Errors.BAD_USER_INPUT(`A project has at most ${PROJECT_TAGS_MAX} features: use the ones it has`);
            await this.db.use(Project, tx).updateById(project.id, { tags: [...known, ...added] });
        }
        return tags;
    }

    //-- the project's PM (or the secretary) sets which of its features a task is about
    async tagTask({ agent, tenant }: AgentCaller, id: string, body: TagTaskBody, tx: ITransaction) {
        const task = await this.requireTask(tenant.id, id, tx);
        const tags = await this.projectTags(agent, tenant.id, task.projectId, body.tags, tx);
        await this.db.use(Task, tx).updateById(task.id, clearable<Task>({ tags: tags.length ? tags : null }));
        await this.tasksChanged(task, tx);
        return taskInfo({ ...task, tags });
    }

    //-- A person often gives work in several messages: what a later one adds goes into the task they gave, by the agent
    //-- holding it, while it is open. Only work a person gave (an agent's own work item is changed by the agent that gave it).
    async addToTask({ agent, tenant }: AgentCaller, id: string, body: AddToTaskBody, tx: ITransaction) {
        const task = await this.requireTask(tenant.id, id, tx);
        if (task.ownerAgentId !== agent.id) throw Errors.ACCESS_DENIED("Only the agent doing the task adds to it");
        if (task.createdByAgentId || !(task.createdByUserId || task.giver)) throw Errors.ACCESS_DENIED("Only work a person gave is added to this way");
        if (CLOSED.includes(task.status) || task.status === TaskStatus.REVIEW) throw Errors.BAD_USER_INPUT("This task is no longer open: take the addition on as new work");
        await this.requireRef(body.added.ref, tx);
        await this.db.use(Task, tx).updateById(task.id, { content: body.content });
        await this.addEvent(task, { type: TaskEventType.REVISED, byAgentId: agent.id, ref: body.added.ref, envelope: body.added.envelope }, tx);
        await this.tasksChanged(task, tx);
        return taskInfo({ ...task, content: body.content });
    }

    private async requireTask(tenantId: string, id: string, tx?: ITransaction) {
        const task = await this.db.use(Task, tx).getById(id).catch(() => undefined);
        if (!task || task.tenantId !== tenantId) throw Errors.NOT_FOUND("Task not found");
        return task;
    }

    //-- tasks --------------------------------------------------------------------------------------------------------

    //-- Work for once the transaction is committed (the outermost one commits it), or now without one. A queue pointer
    //-- is only ever sent for what is committed: sent earlier, it could reach the agent before the item exists. A failure
    //-- here is logged only: the sweeper sends what is still due.
    private async afterCommit(tx: ITransaction | undefined, run: () => Promise<void>) {
        const safe = () => run().catch((error) => this.logger.error("Sending an inbox pointer failed; the sweeper retries", error));
        if (!tx) {
            await safe();
            return;
        }
        const commit = tx.commit.bind(tx);
        tx.commit = async () => {
            await commit();
            await safe();
        };
    }

    //-- a pointer on the owner's queue, after the commit; a pointer for a task that is no longer ready is dropped when
    //-- received. queuedAt is set once it is sent: a task whose send failed is picked up by the sweeper.
    async enqueue(task: Pick<Task, "id" | "ownerAgentId" | "status">, tx?: ITransaction) {
        if (!task.ownerAgentId || task.status !== TaskStatus.READY) return;
        const ownerAgentId = task.ownerAgentId;
        await this.db.use(Task, tx).updateById(task.id, { queuedAt: 0 });
        await this.afterCommit(tx, async () => {
            const now = Date.now();
            await this.queues.send(ownerAgentId, { kind: InboxItemKind.TASK, id: task.id }, groupOf(task.id), `${task.id}-${now}`);
            await this.db.use(Task).updateById(task.id, { queuedAt: now });
        });
    }

    //-- An item the agent must get (a message, a review to do, a review of its work): its outbox row in this transaction,
    //-- its pointer after the commit. The row stays until the agent acknowledges the item; the same item due again (a new
    //-- review of the same task) is a new round of the same row.
    //-- a relay message's pointer on one recipient's queue, in its thread's order
    async deliverMessage(tenantId: string, agentId: string, message: Pick<RelayMessage, "id" | "threadKey">, tx: ITransaction) {
        await this.deliver({ tenantId, agentId, kind: InboxItemKind.MESSAGE, itemId: message.id, groupId: groupOf(`${tenantId}/${message.threadKey}`) }, tx);
    }

    private async deliver(entry: Pick<InboxDelivery, "tenantId" | "agentId" | "kind" | "itemId" | "groupId">, tx: ITransaction) {
        const deliveries = this.db.use(InboxDelivery, tx);
        const existing = await deliveries.getOne({ _eq: { agentId: entry.agentId, kind: entry.kind, itemId: entry.itemId } });
        const row = existing
            ? { ...existing, round: existing.round + 1 }
            : await deliveries.createOne({ ...entry, queuedAt: 0, sends: 0, round: 1 });
        if (existing) await deliveries.updateById(existing.id, { round: row.round });
        await this.afterCommit(tx, () => this.push(row.id));
    }

    //-- one pointer for an outbox row still there (not acknowledged yet)
    private async push(id: string) {
        const row = await this.db.use(InboxDelivery).getById(id).catch(() => undefined);
        if (!row) return;
        const sends = row.sends + 1;
        await this.queues.send(row.agentId, { kind: row.kind, id: row.itemId, delivery: row.id }, row.groupId, `${row.id}-${sends}`);
        await this.db.use(InboxDelivery).updateById(row.id, { queuedAt: Date.now(), sends });
    }

    //-- the inbox pointer held under a task's lease is done with: delete it so it doesn't come back
    private async releaseLease(leaseToken: string | undefined, tx?: ITransaction) {
        if (!leaseToken) return;
        const lease = await this.db.use(InboxLease, tx).getOne({ _eq: { leaseToken } });
        if (!lease) return;
        await this.queues.delete(lease.agentId, lease.receiptHandle).catch(() => undefined);
        await this.db.use(InboxLease, tx).deleteById(lease.id);
    }

    private async requireRef(ref: string, tx: ITransaction) {
        if (!REF.test(ref)) throw Errors.BAD_USER_INPUT("A ref is 16–32 base64url characters");
        //-- one after the other: a transaction's session runs one operation at a time
        const task = await this.db.use(Task, tx).getOne({ _eq: { ref } }, { projection: ["id"] });
        const event = task ? undefined : await this.db.use(TaskEvent, tx).getOne({ _eq: { ref } }, { projection: ["id"] });
        if (task || event) throw Errors.BAD_USER_INPUT("That ref is taken");
    }

    async createTask({ agent, tenant }: AgentCaller, body: CreateTaskBody, tx: ITransaction) {
        if (body.fromMessageId) return await this.recordMessageTask({ agent, tenant }, body, tx);
        if (body.fromJobId) return await this.recordJobTask({ agent, tenant }, body, tx);
        if (body.slackThread || body.larkThread || body.telegramThread || body.googleChatThread) return await this.recordChatTask({ agent, tenant }, body, tx);
        if (body.giver) throw Errors.BAD_USER_INPUT("A giver is named only for work recorded from a Slack, Lark, Telegram or Google Chat thread");
        await this.requireRef(body.ref, tx);
        await this.requireProject(tenant.id, body.projectId, tx);
        if (body.parentId) await this.requireTask(tenant.id, body.parentId, tx);

        const forAgent = AGENT_OWNED.includes(body.kind);
        if (forAgent) {
            if (!body.ownerAgentId) throw Errors.BAD_USER_INPUT("Work and questions go to an agent");
            await this.teammates(tenant.id, [body.ownerAgentId], tx);
        }
        const level = await this.requireChain(agent, body, tx);
        if (forAgent) await this.requireTaskReach(tenant.id, agent, body.ownerAgentId!, body.projectId, tx);
        const tags = body.tags?.length ? await this.projectTags(agent, tenant.id, body.projectId, body.tags, tx) : [];
        //-- a decision or help request goes to a person: the owner unless another member is named (members later)
        const ownerUserId = PERSON_OWNED.includes(body.kind) ? tenant.ownerId : undefined;

        const task = await this.db.use(Task, tx).createOne({
            tenantId: tenant.id,
            ref: body.ref,
            kind: body.kind,
            status: TaskStatus.READY,
            ...(forAgent ? { ownerAgentId: body.ownerAgentId } : { ownerUserId }),
            createdByAgentId: agent.id,
            ...(level && { level }),
            reopens: 0,
            ...(body.projectId && { projectId: body.projectId }),
            ...(body.parentId && { parentId: body.parentId }),
            ...(tags.length && { tags }),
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
        await this.tasksChanged(task, tx);
        return taskInfo(task);
    }

    //-- Who may give whom what (design/task-loop-plan.md §2; nobody skips levels):
    //--   work      secretary → a PM (an order); a project's PM → an engineer on it (a work item)
    //--   question  anyone on the team who can answer: on a project's work, someone on that project or the secretary
    //--   decision  the secretary; a PM on an order the owner gave it directly (the parent task)
    //--   help      any agent (a captcha or a phone code can stop anyone)
    //-- Returns the level of a piece of work.
    private async requireChain(agent: Agent, body: CreateTaskBody, tx: ITransaction) {
        const refuse = (why: string) => Errors.TASK_NOT_ALLOWED(why);
        if (body.kind === TaskKind.HELP) return undefined;
        if (body.kind === TaskKind.DECISION) {
            if (agent.role === Role.SECRETARY) return undefined;
            const parent = body.parentId ? await this.db.use(Task, tx).getById(body.parentId, { projection: ["ownerAgentId", "createdByUserId"] }) : undefined;
            if (agent.role === Role.PROJECT_MANAGER && parent?.createdByUserId && parent.ownerAgentId === agent.id) return undefined;
            throw refuse("Decisions for people go through the secretary, or come from a PM on an order the owner gave it");
        }

        const owner = await this.db.use(Agent, tx).getById(body.ownerAgentId!, { projection: ["id", "role"] });
        if (!owner) throw Errors.NOT_FOUND("Agent not found");
        const projects = (await this.db.use(Project, tx).getRecords({ _eq: { tenantId: agent.tenantId } }, { projection: ["id", "pmId", "engineerIds"] })).filter(
            (project) => !body.projectId || project.id === body.projectId,
        );
        const manages = (pm: string, engineer: string) => projects.some((project) => project.pmId === pm && (project.engineerIds || []).includes(engineer));

        if (body.kind === TaskKind.WORK) {
            if (agent.role === Role.SECRETARY && owner.role === Role.PROJECT_MANAGER) return TaskLevel.ORDER;
            if (agent.role === Role.PROJECT_MANAGER && owner.role === Role.ENGINEER && manages(agent.id, owner.id)) return TaskLevel.WORK_ITEM;
            if (agent.role === Role.SECRETARY && owner.role === Role.ENGINEER) throw refuse("The secretary gives work to a PM, never to an engineer directly");
            throw refuse("Work goes from the secretary to a PM, or from a project's PM to an engineer on that project");
        }
        //-- a question: anyone on the team who can answer (docs/planning-in-the-run-plan.md §4): on a project's work, someone
        //-- on that project (its PM, its engineers) or the secretary (company facts); on work of no project, anyone
        if (owner.id === agent.id) throw refuse("An agent doesn't ask itself");
        const onProject = !body.projectId || owner.role === Role.SECRETARY || projects.some((project) => project.pmId === owner.id || (project.engineerIds || []).includes(owner.id));
        if (!onProject) throw refuse("On a project's work, ask someone on that project, or the secretary");
        return undefined;
    }

    //-- Work given in Slack, Lark or Telegram: the message stays on the agent's machine (its own app got it), so the agent
    //-- records it with the thread to report back in. The giver is whoever asked (docs/message-flow-plan.md Phase 6): a
    //-- member of the company proven on the channel (they review in the console), or a person outside the platform (they
    //-- review in the thread, and this agent records their verdict). No giver named (an older runtime): the owner.
    //-- Only the secretary or a PM. A retry (the same ref, which the agent derives from the message) gets the task it
    //-- already made.
    private async recordChatTask({ agent, tenant }: AgentCaller, body: CreateTaskBody, tx: ITransaction) {
        if ([body.slackThread, body.larkThread, body.telegramThread, body.googleChatThread].filter(Boolean).length > 1) throw Errors.BAD_USER_INPUT("One thread: Slack, Lark, Telegram or Google Chat");
        const existing = await this.db.use(Task, tx).getOne({ _eq: { ref: body.ref } });
        if (existing) {
            if (existing.tenantId !== tenant.id || existing.ownerAgentId !== agent.id || !(existing.slackThread || existing.larkThread || existing.telegramThread || existing.googleChatThread)) {
                throw Errors.BAD_USER_INPUT("That ref is taken");
            }
            return taskInfo(existing);
        }
        if (body.kind !== TaskKind.WORK) throw Errors.BAD_USER_INPUT("Only work is recorded from a chat message");
        const level = levelOf("OWNER", agent.role);
        if (!level) throw Errors.TASK_NOT_ALLOWED("Work for an engineer goes through its PM");
        const giver = await this.chatGiver(tenant, body, tx);
        await this.requireRef(body.ref, tx);
        //-- for a project the agent is on
        if (body.projectId) await this.requireReach(tenant.id, agent, [agent.id], body.projectId, tx);
        const task = await this.db.use(Task, tx).createOne({
            tenantId: tenant.id,
            ref: body.ref,
            kind: TaskKind.WORK,
            status: TaskStatus.READY,
            ownerAgentId: agent.id,
            ...giver,
            ...(body.slackThread && { slackThread: { channel: body.slackThread.channel, threadTs: body.slackThread.threadTs, ...(body.slackThread.connector && { connector: body.slackThread.connector }) } }),
            ...(body.larkThread && { larkThread: { chatId: body.larkThread.chatId, rootId: body.larkThread.rootId, ...(body.larkThread.connector && { connector: body.larkThread.connector }) } }),
            ...(body.telegramThread && {
                telegramThread: {
                    chatId: body.telegramThread.chatId,
                    rootId: body.telegramThread.rootId,
                    ...(body.telegramThread.topicId && { topicId: body.telegramThread.topicId }),
                    ...(body.telegramThread.connector && { connector: body.telegramThread.connector }),
                },
            }),
            ...(body.googleChatThread && {
                googleChatThread: {
                    space: body.googleChatThread.space,
                    rootId: body.googleChatThread.rootId,
                    ...(body.googleChatThread.thread && { thread: body.googleChatThread.thread }),
                    ...(body.googleChatThread.connector && { connector: body.googleChatThread.connector }),
                },
            }),
            level,
            reopens: 0,
            ...(body.projectId && { projectId: body.projectId }),
            ...(body.deadline && { deadline: body.deadline }),
            content: body.content,
            attempts: 0,
        });
        await this.enqueue(task, tx);
        await this.tasksChanged(task, tx);
        return taskInfo(task);
    }

    //-- The giver of work recorded from a thread: a member of the company (createdByUserId), or a person outside the
    //-- platform on the thread's own provider (giver). None named: the owner, as before.
    private async chatGiver(tenant: Tenant, body: CreateTaskBody, tx: ITransaction): Promise<Pick<Task, "createdByUserId" | "giver">> {
        const named: TaskGiverBody | undefined = body.giver;
        if (!named) return { createdByUserId: tenant.ownerId };
        const outside = !!(named.provider || named.account || named.email);
        if (named.userId) {
            if (outside) throw Errors.BAD_USER_INPUT("A giver is a platform user ({ userId }) or a person outside it ({ provider, account }), not both");
            const member = named.userId === tenant.ownerId || !!(await this.db.use(TenantMember, tx).getOne({ _eq: { tenantId: tenant.id, userId: named.userId } }, { projection: ["id"] }));
            if (!member) throw Errors.BAD_USER_INPUT("That giver is not a member of this company");
            return { createdByUserId: named.userId };
        }
        const account = named.account?.trim();
        if (!named.provider || !account) throw Errors.BAD_USER_INPUT("A giver outside the platform has a provider and an account");
        const provider = body.slackThread ? GiverProvider.SLACK : body.larkThread ? GiverProvider.LARK : body.telegramThread ? GiverProvider.TELEGRAM : GiverProvider.GOOGLE_CHAT;
        if (named.provider !== provider) throw Errors.BAD_USER_INPUT(`The giver asked on ${provider}: their account is a ${provider} one`);
        const email = named.email?.trim();
        const giver: OutsideGiver = { provider, account, ...(email && { email }) };
        return { giver };
    }

    //-- Work given in a message to this agent, recorded with that message (one task per message):
    //--   the owner's message on this agent's console chat: the owner is the giver (only the secretary or a PM; an
    //--   engineer pushes back instead);
    //--   an internal relay message another agent of the company sent this agent: that agent is the giver and gets the
    //--   REVIEW, within the usual chain (the secretary gives a PM an order, a project's PM gives its engineer a work item).
    private async recordMessageTask({ agent, tenant }: AgentCaller, body: CreateTaskBody, tx: ITransaction) {
        const message = await this.db.use(RelayMessage, tx).getById(body.fromMessageId!).catch(() => undefined);
        if (!message || message.tenantId !== tenant.id) throw Errors.NOT_FOUND("Message not found");
        //-- the owner's message on this agent's console chat, or on a team chat it went to (mentioned, or as the PM)
        const fromOwner = message.fromUserId === tenant.ownerId && (message.threadKey === chatThread(agent.id) || (!!teamProjectOf(message.threadKey) && message.toAgentIds.includes(agent.id)));
        const fromAgent = !!message.fromAgentId && message.fromAgentId !== agent.id && message.toAgentIds.includes(agent.id) && !isConsoleThread(message.threadKey);
        if (!fromOwner && !fromAgent) throw Errors.NOT_FOUND("Message not found");
        const existing = await this.db.use(Task, tx).getOne({ _eq: { tenantId: tenant.id, fromMessageId: message.id } });
        if (existing) return taskInfo(existing);
        if (body.kind !== TaskKind.WORK) throw Errors.BAD_USER_INPUT("Only work is recorded from a message");

        let level: TaskLevel | undefined;
        let giverAgentId: string | undefined;
        if (fromOwner) {
            //-- work given on a team chat is that project's work
            const team = teamProjectOf(message.threadKey);
            if (team && body.projectId !== team) throw Errors.BAD_USER_INPUT("Work given on a project's team chat is on that project: projectId is the chat's");
            level = levelOf("OWNER", agent.role);
            if (!level) throw Errors.TASK_NOT_ALLOWED("Work for an engineer goes through its PM");
            //-- for a project the agent is on
            if (body.projectId) await this.requireReach(tenant.id, agent, [agent.id], body.projectId, tx);
        } else {
            //-- the giving agent, still on the team; the chain and the project reach as if it had given the task itself
            const giver = await this.requireChatAgent(tenant.id, message.fromAgentId!);
            level = await this.requireChain(giver, { ...body, kind: TaskKind.WORK, ownerAgentId: agent.id }, tx);
            await this.requireTaskReach(tenant.id, giver, agent.id, body.projectId, tx);
            giverAgentId = giver.id;
        }
        await this.requireRef(body.ref, tx);
        const task = await this.db.use(Task, tx).createOne({
            tenantId: tenant.id,
            ref: body.ref,
            kind: TaskKind.WORK,
            status: TaskStatus.READY,
            ownerAgentId: agent.id,
            ...(giverAgentId ? { createdByAgentId: giverAgentId } : { createdByUserId: tenant.ownerId }),
            fromMessageId: message.id,
            ...(level && { level }),
            reopens: 0,
            ...(body.projectId && { projectId: body.projectId }),
            ...(body.deadline && { deadline: body.deadline }),
            content: body.content,
            attempts: 0,
        });
        await this.enqueue(task, tx);
        await this.tasksChanged(task, tx);
        return taskInfo(task);
    }

    //-- Work a run of one of this agent's jobs takes on (docs/agent-jobs-plan.md): the job's giver gives it and reviews it,
    //-- as if they had asked in a message: a member of the company (the console), or another agent (its inbox, within the
    //-- chain). A person outside the platform is recorded in the thread they set the job in (recordChatTask). One task per
    //-- run: its ref says which.
    private async recordJobTask({ agent, tenant }: AgentCaller, body: CreateTaskBody, tx: ITransaction) {
        const job = await this.db.use(AgentJob, tx).getOne({ _eq: { id: body.fromJobId!, agentId: agent.id } });
        if (!job || job.tenantId !== tenant.id) throw Errors.NOT_FOUND("Job not found");
        if (body.kind !== TaskKind.WORK) throw Errors.BAD_USER_INPUT("Only work is recorded from a job");
        const existing = await this.db.use(Task, tx).getOne({ _eq: { ref: body.ref } });
        if (existing) {
            if (existing.tenantId !== tenant.id || existing.ownerAgentId !== agent.id) throw Errors.BAD_USER_INPUT("That ref is taken");
            return taskInfo(existing);
        }
        let level: TaskLevel | undefined;
        let giver: Pick<Task, "createdByUserId" | "createdByAgentId">;
        if (job.giver.userId) {
            level = levelOf("OWNER", agent.role);
            if (!level) throw Errors.TASK_NOT_ALLOWED("Work for an engineer goes through its PM");
            if (body.projectId) await this.requireReach(tenant.id, agent, [agent.id], body.projectId, tx);
            giver = { createdByUserId: job.giver.userId };
        } else if (job.giver.agentId) {
            const from = await this.requireChatAgent(tenant.id, job.giver.agentId);
            level = await this.requireChain(from, { ...body, kind: TaskKind.WORK, ownerAgentId: agent.id }, tx);
            await this.requireTaskReach(tenant.id, from, agent.id, body.projectId, tx);
            giver = { createdByAgentId: from.id };
        } else {
            throw Errors.BAD_USER_INPUT("A job set by a person outside the platform records its work in the thread they set it in");
        }
        await this.requireRef(body.ref, tx);
        const task = await this.db.use(Task, tx).createOne({
            tenantId: tenant.id,
            ref: body.ref,
            kind: TaskKind.WORK,
            status: TaskStatus.READY,
            ownerAgentId: agent.id,
            ...giver,
            ...(level && { level }),
            reopens: 0,
            ...(body.projectId && { projectId: body.projectId }),
            ...(body.deadline && { deadline: body.deadline }),
            content: body.content,
            attempts: 0,
        });
        await this.enqueue(task, tx);
        await this.tasksChanged(task, tx);
        return taskInfo(task);
    }

    //-- The owner gives work in the console: to the secretary (a request) or a PM (an order), never an engineer.
    async giveFromOwner(tenant: Tenant, userId: string, body: GiveTaskBody, tx: ITransaction) {
        await this.requireRef(body.ref, tx);
        const receiver = await this.requireChatAgent(tenant.id, body.ownerAgentId);
        const level = levelOf("OWNER", receiver.role);
        if (!level) throw Errors.TASK_NOT_ALLOWED("Give work to the secretary or a PM; they bring it to the engineers");
        //-- an order is for a project the PM runs, or for none
        const project = await this.requireProject(tenant.id, body.projectId, tx);
        if (project && project.pmId !== receiver.id) throw Errors.BAD_USER_INPUT(`${receiver.name} doesn't run ${project.name}`);
        const projectId = project?.id;
        const task = await this.db.use(Task, tx).createOne({
            tenantId: tenant.id,
            ref: body.ref,
            kind: TaskKind.WORK,
            status: TaskStatus.READY,
            ownerAgentId: receiver.id,
            createdByUserId: userId,
            level,
            reopens: 0,
            ...(projectId && { projectId }),
            ...(body.deadline && { deadline: body.deadline }),
            content: body.content,
            attempts: 0,
        });
        await this.enqueue(task, tx);
        await this.tasksChanged(task, tx);
        return taskInfo(task);
    }

    //-- The owner (holding the lease) records progress and hands the task in; "done" is never its own call: the creator
    //-- accepts it (or reopens it). A finished task wakes the tasks waiting on it.
    private async addEvent(task: Task, event: Pick<TaskEvent, "type"> & Partial<Pick<TaskEvent, "ref" | "byAgentId" | "byUserId" | "verdict" | "estimate" | "envelope">>, tx: ITransaction) {
        if (event.ref) await this.requireRef(event.ref, tx);
        return await this.db.use(TaskEvent, tx).createOne({
            tenantId: task.tenantId,
            taskId: task.id,
            ref: event.ref || newToken().slice(0, 22),
            type: event.type,
            ...(event.byAgentId && { byAgentId: event.byAgentId }),
            ...(event.byUserId && { byUserId: event.byUserId }),
            ...(event.verdict && { verdict: event.verdict }),
            ...(event.estimate && { estimate: event.estimate }),
            ...(event.envelope && { envelope: event.envelope }),
        });
    }

    //-- The receiver (holding the lease) records progress, estimates, revises the description with the giver, waits on
    //-- the tasks it broke this one into, and hands it in with evidence; "done" is never its own call: the giver
    //-- reviews it (or, for a question, accepts the answer). A finished task wakes the tasks waiting on it.
    async updateTask({ agent, tenant }: AgentCaller, id: string, body: UpdateTaskBody, tx: ITransaction) {
        const task = await this.requireTask(tenant.id, id, tx);
        if (!body.leaseToken) {
            //-- a person who gave the task said in a conversation with the agent doing it that it is accepted, reopened or
            //-- done: the agent records their word (the event names both: the person's verdict, recorded by the agent)
            if (body.giversWord) return await this.giversWord(task, agent, tenant, body, tx);
            //-- a giver outside the platform has no inbox: they review in the thread, and the agent doing the work
            //-- records their verdict on their behalf
            if (task.giver && !task.createdByAgentId && !task.createdByUserId && task.ownerAgentId === agent.id) {
                return await this.review(task, { byAgentId: agent.id }, body.review, body.status, tx);
            }
            if (task.createdByAgentId !== agent.id) throw Errors.ACCESS_DENIED("Only the task's giver accepts or reopens it");
            if (PERSON_OWNED.includes(task.kind)) return await this.personAnswered(task, agent.id, body, tx);
            return await this.review(task, { byAgentId: agent.id }, body.review, body.status, tx);
        }

        const now = Date.now();
        const update: Clearable<Task> = {};
        if (task.ownerAgentId !== agent.id || task.status !== TaskStatus.IN_PROGRESS || task.leaseToken !== body.leaseToken || (task.leaseUntil ?? 0) < now) {
            throw Errors.ACCESS_DENIED("This lease has ended: receive the task again");
        }
        if (body.progress) update.progress = body.progress;
        if (body.outputs) update.outputs = body.outputs;
        if (body.estimate) {
            if (body.estimate < now - 60_000) throw Errors.BAD_USER_INPUT("An estimate is in the future");
            if (task.estimate && task.estimate !== body.estimate) await this.addEvent(task, { type: TaskEventType.RE_ESTIMATED, byAgentId: agent.id, estimate: body.estimate }, tx);
            update.estimate = body.estimate;
        }
        if (body.revised) await this.addEvent(task, { type: TaskEventType.REVISED, byAgentId: agent.id, ref: body.revised.ref, envelope: body.revised.envelope }, tx);

        if (body.waitOn?.length) {
            const children = await this.db.use(Task, tx).getByIds([...new Set(body.waitOn)]);
            if (children.length !== new Set(body.waitOn).size || children.some((child) => child.tenantId !== tenant.id || child.parentId !== task.id)) {
                throw Errors.BAD_USER_INPUT("A task waits only on the tasks broken down from it");
            }
            const open = children.filter((child) => !CLOSED.includes(child.status)).map((child) => child.id);
            if (open.length) Object.assign(update, { status: TaskStatus.WAITING, waitingOn: [...new Set([...(task.waitingOn || []), ...open])], leaseToken: null, leaseUntil: null });
        } else if (body.status && body.status !== TaskStatus.IN_PROGRESS) {
            if (![TaskStatus.REVIEW, TaskStatus.FAILED, TaskStatus.READY, TaskStatus.BLOCKED].includes(body.status)) {
                throw Errors.BAD_USER_INPUT("The receiver hands a task in for review, gives it back, or fails it");
            }
            //-- blocked only at the spending cap: it waits for the tenant owner to continue it (continueTask)
            if (body.status === TaskStatus.BLOCKED && body.reason !== BUDGET_CAP_REASON) {
                throw Errors.BAD_USER_INPUT("The receiver blocks a task only at the spending cap");
            }
            if (body.status === TaskStatus.REVIEW) {
                if (task.kind === TaskKind.WORK && !body.handIn) throw Errors.BAD_USER_INPUT("Work is handed in with its evidence");
                const open = task.kind === TaskKind.WORK ? await this.openChildren(task, tx) : [];
                if (open.length) throw Errors.BAD_USER_INPUT("The tasks broken down from this one aren't done yet");
                if (body.handIn) await this.addEvent(task, { type: TaskEventType.HANDED_IN, byAgentId: agent.id, ref: body.handIn.ref, envelope: body.handIn.envelope }, tx);
                update.handedInAt = now;
            }
            Object.assign(update, { status: body.status, leaseToken: null, leaseUntil: null, ...(body.reason && { reason: body.reason }) });
            if (body.status === TaskStatus.FAILED) {
                update.doneAt = now;
                //-- why it gave up (its last error), sealed: the tenant owner reads it in the console
                if (body.failure) await this.addEvent(task, { type: TaskEventType.FAILED, byAgentId: agent.id, ref: body.failure.ref, envelope: body.failure.envelope }, tx);
            }
        }

        await this.db.use(Task, tx).updateById(task.id, clearable<Task>(update));
        const updated: Task = { ...task, ...clearable<Task>(update) };
        //-- a failed task's check jobs go with it
        if (CLOSED.includes(updated.status)) await endTaskJobs(this.db, task.id, tx);
        if (updated.status !== TaskStatus.IN_PROGRESS) await this.releaseLease(task.leaseToken, tx);
        if (updated.status === TaskStatus.READY) await this.enqueue(updated, tx);
        //-- the giver's turn: a review item on its inbox (a giver outside the platform has none: the agent posts the
        //-- hand-in in their thread and records their verdict; a person in the console reviews there)
        if (updated.status === TaskStatus.REVIEW && updated.createdByAgentId) {
            await this.deliver({ tenantId: updated.tenantId, agentId: updated.createdByAgentId, kind: InboxItemKind.REVIEW, itemId: updated.id, groupId: groupOf(`review/${updated.id}`) }, tx);
        }
        if (CLOSED.includes(updated.status)) await this.wakeDependents(updated, tx);
        await this.tasksChanged(updated, tx);
        return taskInfo(updated);
    }

    //-- A question to a person (help, a decision) is answered on whatever channel the agent reached them on: the agent that
    //-- asked closes it with the answer (sealed in outputs), or withdraws it (failed); what waited on it goes on.
    private async personAnswered(task: Task, agentId: string, body: UpdateTaskBody, tx: ITransaction) {
        if (CLOSED.includes(task.status)) throw Errors.BAD_USER_INPUT("This question is already closed");
        if (body.status !== TaskStatus.DONE && body.status !== TaskStatus.FAILED) throw Errors.BAD_USER_INPUT("Close the question as answered or withdrawn");
        if (body.status === TaskStatus.DONE && !body.outputs) throw Errors.BAD_USER_INPUT("An answered question carries the answer");
        const now = Date.now();
        const update: Clearable<Task> = { status: body.status, doneAt: now, ...(body.outputs && { outputs: body.outputs }), ...(body.reason && { reason: body.reason }) };
        await this.db.use(Task, tx).updateById(task.id, clearable<Task>(update));
        const updated: Task = { ...task, ...clearable<Task>(update) };
        await endTaskJobs(this.db, task.id, tx);
        await this.wakeDependents(updated, tx);
        await this.tasksChanged({ ...updated, createdByAgentId: agentId }, tx);
        return taskInfo(updated);
    }

    //-- The tenant owner gives a task another attempt, in the same workspace: one stopped at the spending cap, or work that
    //-- failed (a part of a bigger task is tried again by whoever broke it down, not here: its parent already went on)
    async continueTask(task: Task, userId: string, tx: ITransaction) {
        const capped = task.status === TaskStatus.BLOCKED && task.reason === BUDGET_CAP_REASON;
        const failed = task.status === TaskStatus.FAILED && task.kind === TaskKind.WORK && !task.parentId;
        if (!capped && !failed) throw Errors.BAD_USER_INPUT("Only a task stopped at the spending cap, or failed work, is tried again");
        const update: Clearable<Task> = { status: TaskStatus.READY, reason: null, doneAt: null };
        if (failed) await this.addEvent(task, { type: TaskEventType.RETRIED, byUserId: userId }, tx);
        await this.db.use(Task, tx).updateById(task.id, clearable<Task>(update));
        const updated: Task = { ...task, ...clearable<Task>(update) };
        await this.enqueue(updated, tx);
        await this.tasksChanged(updated, tx);
        return taskInfo(updated);
    }

    //-- A person's word on a task they gave, recorded by the agent doing it: in review, their review (accept or reopen);
    //-- blocked or failed, done as with the console's Mark as. Said in the console, the message must be theirs, to this
    //-- agent, after the task was given; said on a chat app, the agent's runtime proved the sender, as for a giver outside
    //-- the platform. The secretary represents the tenant owner: its message to this agent, after the task was given,
    //-- carries the tenant owner's word on work they gave.
    private async giversWord(task: Task, agent: Agent, tenant: Tenant, body: UpdateTaskBody, tx: ITransaction) {
        const word = body.giversWord!;
        if (!task.createdByUserId || task.ownerAgentId !== agent.id) throw Errors.ACCESS_DENIED("Only the agent doing a task a person gave records their word on it");
        if (word.messageId) {
            const message = await this.db.use(RelayMessage, tx).getById(word.messageId).catch(() => undefined);
            const after = !!message && message.tenantId === task.tenantId && (message.createdAt ?? 0) >= (task.createdAt ?? 0);
            const theirs = after && message!.fromUserId === task.createdByUserId && message!.threadKey === chatThread(agent.id);
            const bySecretary = after && !theirs && task.createdByUserId === tenant.ownerId && !!message!.fromAgentId && message!.toAgentIds.includes(agent.id)
                && (await this.db.use(Agent, tx).getOne({ _eq: { id: message!.fromAgentId, tenantId: task.tenantId } }))?.role === Role.SECRETARY;
            if (!theirs && !bySecretary) throw Errors.ACCESS_DENIED("That message isn't theirs, or the secretary's, to this agent about this task");
        } else if (!word.provider || !GIVERS_WORD_PROVIDERS.includes(word.provider)) {
            throw Errors.BAD_USER_INPUT("Say where they said it: the console message, or the chat app");
        }
        const by = { byAgentId: agent.id, byUserId: task.createdByUserId };
        if (task.status === TaskStatus.REVIEW) return await this.review(task, by, body.review, body.status, tx);
        if (body.status !== TaskStatus.DONE || !MARKABLE_FROM.includes(task.status)) throw Errors.BAD_USER_INPUT("Only a task in review is accepted or reopened; a blocked or failed one is marked done");
        return taskInfo(await this.close(task, task.createdByUserId, TaskStatus.DONE, tx, agent.id));
    }

    //-- The tenant owner closes a task by hand (the console's Mark as): one in review, blocked or failed, as done or
    //-- cancelled. Cancelling cancels its open subtasks too, all the way down. A review an agent still had to do goes
    //-- stale (its inbox item is dropped when next handed out); whatever waits on the task is woken.
    async markTask(task: Task, userId: string, status: TaskStatus, tx: ITransaction) {
        if (!MARKABLE_STATUSES.includes(status)) throw Errors.BAD_USER_INPUT("Mark a task done or cancelled");
        if (!MARKABLE_FROM.includes(task.status)) throw Errors.BAD_USER_INPUT("Only a task in review, blocked or failed is marked done or cancelled");
        const updated = await this.close(task, userId, status, tx);
        if (status === TaskStatus.CANCELLED) await this.cancelOpenBelow(task, userId, tx);
        return taskInfo(updated);
    }

    private async close(task: Task, userId: string, status: TaskStatus, tx: ITransaction, byAgentId?: string) {
        await this.addEvent(task, { type: status === TaskStatus.DONE ? TaskEventType.MARKED_DONE : TaskEventType.MARKED_CANCELLED, byUserId: userId, ...(byAgentId && { byAgentId }) }, tx);
        const update: Clearable<Task> = { status, doneAt: Date.now(), leaseToken: null, leaseUntil: null };
        await this.db.use(Task, tx).updateById(task.id, clearable<Task>(update));
        const updated: Task = { ...task, ...clearable<Task>(update) };
        await this.releaseLease(task.leaseToken, tx);
        await endTaskJobs(this.db, task.id, tx);
        await this.wakeDependents(updated, tx);
        await this.tasksChanged(updated, tx);
        return updated;
    }

    //-- every open task below one (subtasks, their subtasks, the questions and help asked for them), cancelled
    private async cancelOpenBelow(task: Task, userId: string, tx: ITransaction) {
        const children = await this.db.use(Task, tx).getRecords({ _eq: { tenantId: task.tenantId, parentId: task.id } });
        for (const child of children) {
            if (!CLOSED.includes(child.status)) await this.close(child, userId, TaskStatus.CANCELLED, tx);
            await this.cancelOpenBelow(child, userId, tx);
        }
    }

    private async openChildren(task: Task, tx?: ITransaction) {
        const children = await this.db.use(Task, tx).getRecords({ _eq: { tenantId: task.tenantId, parentId: task.id, kind: TaskKind.WORK } }, { projection: ["id", "status"] });
        return children.filter((child) => !CLOSED.includes(child.status));
    }

    //-- The giver's review of a task in review (an agent here, the owner from the console). Work needs a review record:
    //-- accept (done) or reopen (back to the receiver, reopens + 1). A question's answer may be accepted without one.
    async review(task: Task, by: { byAgentId?: string; byUserId?: string }, review: TaskReviewBody | undefined, status: TaskStatus | undefined, tx: ITransaction) {
        if (task.status !== TaskStatus.REVIEW) throw Errors.BAD_USER_INPUT("Only a task in review is accepted or reopened");
        if (task.kind === TaskKind.WORK && !review) throw Errors.BAD_USER_INPUT("Work is accepted or reopened with a review");
        const accept = review ? review.verdict !== ReviewVerdict.REOPEN : status === TaskStatus.DONE;
        if (!review && status !== TaskStatus.DONE && status !== TaskStatus.READY) throw Errors.BAD_USER_INPUT("Accept the answer, or reopen it");
        if (accept && (await this.openChildren(task, tx)).length) throw Errors.BAD_USER_INPUT("The tasks broken down from this one aren't done yet");
        if (review) await this.addEvent(task, { type: TaskEventType.REVIEWED, ...by, ref: review.ref, verdict: review.verdict, envelope: review.envelope }, tx);
        //-- the receiver hears about every review, whoever gave the task (the owner in the console, or an agent)
        if (review && task.ownerAgentId) {
            await this.deliver({ tenantId: task.tenantId, agentId: task.ownerAgentId, kind: InboxItemKind.REVIEWED, itemId: task.id, groupId: groupOf(`reviewed/${task.id}`) }, tx);
        }

        const now = Date.now();
        const reopens = (task.reopens || 0) + 1;
        //-- agents reviewing agents stop after MAX_REOPENS: the next reopen fails the task, and its giver (woken as for any
        //-- failed part) decides what comes next; a person reviewing (the owner in the console, or a giver outside the
        //-- platform whose verdict the agent records, or a person whose word the agent records) has no limit
        const exhausted = !accept && !!by.byAgentId && !by.byUserId && !task.giver && reopens > MAX_REOPENS;
        const update: Clearable<Task> = accept
            ? { status: TaskStatus.DONE, doneAt: now }
            : exhausted
              ? { status: TaskStatus.FAILED, reopens, reason: "reopened-too-often", leaseToken: null, leaseUntil: null }
              : { status: TaskStatus.READY, reopens };
        await this.db.use(Task, tx).updateById(task.id, clearable<Task>(update));
        const updated: Task = { ...task, ...clearable<Task>(update) };
        //-- accepted, failed or reopened: the task's check jobs are over (docs/agent-git-access-plan.md §3.3)
        await endTaskJobs(this.db, task.id, tx);
        if (updated.status === TaskStatus.READY) await this.enqueue(updated, tx);
        else await this.wakeDependents(updated, tx);
        await this.tasksChanged(updated, tx);
        return taskInfo(updated);
    }

    async events(tenantId: string, taskId: string) {
        return (await this.db.use(TaskEvent).getRecords({ _eq: { tenantId, taskId } }, { order: [{ createdAt: "asc" }] })).map(eventInfo);
    }

    async detail(tenantId: string, id: string) {
        const task = await this.requireTask(tenantId, id);
        const [events, children] = await Promise.all([this.events(tenantId, id), this.db.use(Task).getRecords({ _eq: { tenantId, parentId: id } }, { order: [{ createdAt: "asc" }] })]);
        return { task: taskInfo(task), events, children: children.map(taskInfo) };
    }

    //-- For giving work to the right agent (design/task-loop-plan.md §2): each agent's open work as the receiver, and what
    //-- the platform knows of its past work (90 days): counts and dates only, never content.
    async workloads(tenantId: string, now = Date.now()) {
        const [open, recent] = await Promise.all([
            this.db.use(Task).getRecords({ _and: [{ _eq: { tenantId, kind: TaskKind.WORK } }, { _in: { status: OPEN_TASK_STATUSES } }] }, { projection: ["ownerAgentId", "status", "deadline", "estimate", "createdAt"], limit: 2000 }),
            this.db
                .use(Task)
                .getRecords(
                    { _and: [{ _eq: { tenantId, kind: TaskKind.WORK } }, { _in: { status: CLOSED } }, { _gt: { doneAt: now - 90 * 24 * 3600 * 1000 } }] },
                    { projection: ["ownerAgentId", "status", "deadline", "doneAt", "reopens", "createdAt"], limit: 2000 },
                ),
        ]);
        const of = (agentId: string): { workload: RuntimeWorkload; record: RuntimeTrackRecord } => {
            const mine = open.filter((task) => task.ownerAgentId === agentId);
            const count = (status: TaskStatus) => mine.filter((task) => task.status === status).length;
            const deadlines = mine.map((task) => task.deadline).filter((at): at is number => !!at);
            //-- work in review is handed in: it holds the agent no longer
            const finishes = mine
                .filter((task) => task.status !== TaskStatus.REVIEW)
                .map((task) => task.estimate || task.deadline)
                .filter((at): at is number => !!at);
            const past = recent.filter((task) => task.ownerAgentId === agentId);
            const given = [...mine, ...past].map((task) => task.createdAt).filter((at): at is number => !!at);
            const done = past.filter((task) => task.status === TaskStatus.DONE);
            const dated = done.filter((task) => task.deadline && task.doneAt);
            const onTime = dated.filter((task) => (task.doneAt ?? 0) <= (task.deadline ?? 0)).length;
            return {
                workload: {
                    ready: count(TaskStatus.READY),
                    inProgress: count(TaskStatus.IN_PROGRESS),
                    waiting: count(TaskStatus.WAITING) + count(TaskStatus.BLOCKED),
                    inReview: count(TaskStatus.REVIEW),
                    ...(deadlines.length && { nextDeadline: Math.min(...deadlines) }),
                    ...(finishes.length && { freeAt: Math.max(...finishes) }),
                    ...(given.length && { lastGivenAt: Math.max(...given) }),
                },
                record: {
                    done: done.length,
                    firstTime: done.filter((task) => !task.reopens).length,
                    reopens: done.reduce((sum, task) => sum + (task.reopens || 0), 0),
                    onTime,
                    late: dated.length - onTime,
                    //-- work the tenant owner cancelled is no failure of the agent's
                    failed: past.filter((task) => task.status === TaskStatus.FAILED).length,
                },
            };
        };
        return of;
    }

    //-- The rule for a task's files (a hand-in's screenshots): they live in the task receiver's space, and the agents in
    //-- the task's chain read them: the giver and receiver of the task or of any task above it (the PM reviewing a work
    //-- item, the secretary reviewing the order it belongs to). People in the company read them in the console.
    async inTaskChain(tenantId: string, taskId: string, agentId: string) {
        let id: string | undefined = taskId;
        for (let depth = 0; id && depth < 8; depth++) {
            const task: Pick<Task, "tenantId" | "ownerAgentId" | "createdByAgentId" | "parentId"> | undefined = await this.db
                .use(Task)
                .getById(id, { projection: ["tenantId", "ownerAgentId", "createdByAgentId", "parentId"] })
                .catch(() => undefined);
            if (!task || task.tenantId !== tenantId) return false;
            if (task.ownerAgentId === agentId || task.createdByAgentId === agentId) return true;
            id = task.parentId;
        }
        return false;
    }

    //-- a read link for one of the task's files, in its receiver's space (the caller is checked against the rule above)
    async taskFileUrl(tenant: Tenant, taskId: string, objectKey: string) {
        const task = await this.requireTask(tenant.id, taskId);
        if (!taskFileKey(task.id).test(objectKey) || !task.ownerAgentId) throw Errors.BAD_USER_INPUT("Not a file of this task");
        return await this.space.link(tenant, await this.requireChatAgent(tenant.id, task.ownerAgentId), objectKey, "read");
    }

    //-- tasks an agent holds or gave (newest first)
    //-- `projectId`: only that project's
    async tasksOf(tenantId: string, agentId: string, openOnly: boolean, projectId?: string) {
        const tasks = await this.db.use(Task).getRecords(
            {
                _and: [
                    { _eq: { tenantId, ...(projectId && { projectId }) } },
                    { _or: [{ _eq: { ownerAgentId: agentId } }, { _eq: { createdByAgentId: agentId } }] },
                    ...(openOnly ? [{ _in: { status: OPEN_TASK_STATUSES } }] : []),
                ],
            },
            { order: [{ createdAt: "desc" }], limit: 100 },
        );
        return tasks.map(taskInfo);
    }

    //-- the company's tasks, a page at a time, newest first (the console's board and list): one project's (it must be
    //-- this company's), those on no project (NO_PROJECT), or all; `tag` only those about that feature; `from`/`to`
    //-- only those given within that time. Work only: a question, decision or help request is part of the task it was
    //-- asked from (its detail's questions), never a card of its own
    async taskPage(tenantId: string, query: TaskPageQuery): Promise<TaskPage> {
        const none = query.projectId === NO_PROJECT;
        if (query.projectId && !none) await this.requireProject(tenantId, query.projectId);
        const feature = query.tag ? cleanTag(query.tag) : "";
        const from = Number(query.from) || 0;
        const to = Number(query.to) || 0;
        const current = Math.max(1, Math.floor(Number(query.page)) || 1);
        const { total, records } = await this.db.use(Task).getMany(
            {
                _and: [
                    { _eq: { tenantId } },
                    { _eq: { kind: TaskKind.WORK } },
                    ...(none ? [{ _eq: { projectId: undefined } }] : query.projectId ? [{ _eq: { projectId: query.projectId } }] : []),
                    ...(feature ? [{ _in: { tags: [feature] } }] : []),
                    ...(from ? [{ _gte: { createdAt: from } }] : []),
                    ...(to ? [{ _lte: { createdAt: to } }] : []),
                    ...(String(query.hideCancelled) === "true" ? [{ _neq: { status: TaskStatus.CANCELLED } }] : []),
                ],
            },
            { order: [{ createdAt: "desc" }], limit: TASKS_PER_PAGE, page: current },
        );
        return { tasks: records.map(taskInfo), total, page: current };
    }

    private async wakeDependents(done: Task, tx: ITransaction) {
        const waiting = await this.db.use(Task, tx).getRecords({ _and: [{ _in: { waitingOn: [done.id] } }, { _in: { status: [TaskStatus.WAITING, TaskStatus.BLOCKED] } }] });
        for (const task of waiting) {
            const waitingOn = (task.waitingOn || []).filter((item) => item !== done.id);
            const ready = !waitingOn.length;
            await this.db.use(Task, tx).updateById(task.id, { waitingOn, ...(ready && { status: TaskStatus.READY }) });
            if (ready) await this.enqueue({ ...task, status: TaskStatus.READY }, tx);
            await this.tasksChanged(task, tx);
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
            if (reset) {
                await this.enqueue({ ...task, status: TaskStatus.READY });
                await this.tasksChanged(task);
            }
        }
        const stale = await this.db
            .use(Task)
            .getRecords({ _and: [{ _eq: { status: TaskStatus.READY } }, { _or: [{ _eq: { queuedAt: undefined } }, { _lt: { queuedAt: now - REQUEUE_AFTER_MS } }] }] }, { limit: 200 });
        for (const task of stale) await this.enqueue(task);
        const redelivered = await this.redeliver(now);
        await this.db.use(InboxLease).deleteMany({ _lt: { leaseUntil: now - 24 * 3600 * 1000 } });
        return { expired: expired.length, requeued: stale.length, redelivered };
    }

    //-- Items not acknowledged yet get a fresh pointer: one whose send failed after its commit, one lost from the queue,
    //-- one in the dead letters after the agent kept failing on it. Not while the agent holds it under a live lease.
    private async redeliver(now: number) {
        const due = await this.db
            .use(InboxDelivery)
            .getRecords({ _and: [{ _lt: { queuedAt: now - REDELIVER_AFTER_MS } }, { _lt: { createdAt: now - REDELIVER_GRACE_MS } }] }, { order: [{ queuedAt: "asc" }], limit: 200 });
        let sent = 0;
        for (const row of due) {
            if (row.createdAt < now - DELIVERY_GIVE_UP_MS) {
                this.logger.error(`Inbox item ${row.kind} ${row.itemId} for agent ${row.agentId} was not acknowledged in a week (${row.sends} pointers): given up`);
                await this.db.use(InboxDelivery).deleteById(row.id);
                continue;
            }
            const held = await this.db.use(InboxLease).getOne({ _and: [{ _eq: { agentId: row.agentId, kind: row.kind, itemId: row.itemId } }, { _gt: { leaseUntil: now } }] }, { projection: ["id"] });
            if (held) continue;
            try {
                await this.push(row.id);
                sent++;
            } catch (error) {
                this.logger.error(`Redelivering ${row.kind} ${row.itemId} to agent ${row.agentId} failed`, error);
            }
        }
        return sent;
    }

    //-- the relay -----------------------------------------------------------------------------------------------------

    async send({ agent, tenant }: AgentCaller, body: SendMessageBody, tx: ITransaction) {
        const team = teamProjectOf(body.threadKey);
        const mentions = [...new Set(body.mentionAgentIds ?? [])];
        //-- a project's team chat: about that project, everyone on it reads it (the people in the console too), and
        //-- the agents it mentions get it
        if (team && body.projectId !== team) throw Errors.BAD_USER_INPUT("A team chat message is about its project: projectId is the thread's");
        if (!team && mentions.length) throw Errors.BAD_USER_INPUT("Mentions are for a project's team chat");
        //-- (on a team chat, mentioning itself doesn't send it to itself)
        const recipients = (await this.teammates(tenant.id, [...new Set([...body.toAgentIds, ...mentions])], tx)).filter((id) => !team || id !== agent.id);
        //-- the owner is reached on the agent's own console thread only (the console reads it; no queue)
        if (body.toOwner && !team && body.threadKey !== chatThread(agent.id)) throw Errors.BAD_USER_INPUT("The owner is reached on your console thread");
        if (!recipients.length && !body.toOwner && !team) throw Errors.BAD_USER_INPUT("A message needs a recipient");
        //-- on a team chat the writer is on the project too, even when it mentions no one
        await this.requireReach(tenant.id, agent, team ? [...new Set([agent.id, ...recipients])] : recipients, body.projectId, tx);
        if (body.taskId) await this.requireTask(tenant.id, body.taskId, tx);
        const fileKeys = [...new Set(body.fileKeys ?? [])];
        if (fileKeys.length > MESSAGE_FILES_MAX || fileKeys.some((key) => !CHAT_OBJECT_KEY.test(key))) {
            throw Errors.BAD_USER_INPUT(`A message carries at most ${MESSAGE_FILES_MAX} files, each a chat file of the sender`);
        }

        //-- the outbox key: sending again is the same message, and isn't delivered twice
        const existing = await this.db.use(RelayMessage, tx).getOne({ _eq: { tenantId: tenant.id, dedupeKey: body.dedupeKey } }, { projection: ["id"] });
        if (existing) return { id: existing.id };

        const message = await this.db.use(RelayMessage, tx).createOne({
            tenantId: tenant.id,
            threadKey: body.threadKey,
            fromAgentId: agent.id,
            toAgentIds: recipients,
            ...(body.toOwner && !team && { toUserIds: [tenant.ownerId] }),
            ...(body.projectId && { projectId: body.projectId }),
            ...(mentions.length && { mentionAgentIds: mentions }),
            ...(body.taskId && { taskId: body.taskId }),
            dedupeKey: body.dedupeKey,
            envelope: body.envelope,
            ...(fileKeys.length && { fileKeys }),
        });
        for (const recipient of recipients) {
            await this.deliver({ tenantId: tenant.id, agentId: recipient, kind: InboxItemKind.MESSAGE, itemId: message.id, groupId: groupOf(`${tenant.id}/${body.threadKey}`) }, tx);
        }
        //-- a reply in the agent's console chat, or anything said on a team chat: open consoles show it
        if (team) await this.realtime.publish(tenant.id, RealtimeEventType.TEAM_CHAT, { projectId: team, agentId: agent.id, fromAgent: true, tx });
        else if (body.toOwner) await this.realtime.publish(tenant.id, RealtimeEventType.CHAT, { agentId: agent.id, fromAgent: true, tx });
        return { id: message.id };
    }

    //-- the console's chat with an agent --------------------------------------------------------------------------------

    async requireChatAgent(tenantId: string, agentId: string) {
        const agent = await this.db.use(Agent).getById(agentId).catch(() => undefined);
        if (!agent || agent.tenantId !== tenantId || agent.status === AgentStatus.DELETED) throw Errors.NOT_FOUND("Agent not found");
        return agent;
    }

    //-- An agent asks the owner for help: an open HELP item in Need attention. It says only who needs help; what for,
    //-- and the owner's answer, are in the agent's chat (sealed). One open item per agent at a time.
    async raiseHelp({ agent, tenant }: AgentCaller, tx: ITransaction) {
        const open = await this.db.use(Attention, tx).getOne({ _eq: { tenantId: tenant.id, agentId: agent.id, kind: AttentionKind.HELP, state: AttentionState.OPEN } }, { projection: ["id"] });
        const item = open || (await this.db.use(Attention, tx).createOne({ tenantId: tenant.id, agentId: agent.id, kind: AttentionKind.HELP, state: AttentionState.OPEN, title: `${agent.name} needs your help` }));
        await this.realtime.publish(tenant.id, RealtimeEventType.ATTENTION, { agentId: agent.id, tx });
        return item;
    }

    //-- An agent asks to install system packages (its terminal isn't root): an APPROVAL item the owner approves or rejects.
    //-- The packages are in the title, so the owner sees exactly what will be installed; why is in the agent's chat.
    async raiseInstall({ agent, tenant }: AgentCaller, packages: string[], tx: ITransaction) {
        const names = [...new Set(packages.map((name) => name.trim()))];
        if (!names.length || names.length > INSTALL_MAX_PACKAGES || names.some((name) => !INSTALL_PACKAGE.test(name))) {
            throw Errors.BAD_USER_INPUT(`Up to ${INSTALL_MAX_PACKAGES} Debian package names`);
        }
        const title = `${agent.name} asks to install: ${names.join(", ")}`.slice(0, 256);
        const item = await this.db.use(Attention, tx).createOne({ tenantId: tenant.id, agentId: agent.id, kind: AttentionKind.APPROVAL, state: AttentionState.OPEN, title });
        await this.realtime.publish(tenant.id, RealtimeEventType.ATTENTION, { agentId: agent.id, tx });
        return item;
    }

    async ownAttention({ agent, tenant }: AgentCaller, id: string, tx?: ITransaction) {
        const item = await this.db.use(Attention, tx).getById(id).catch(() => undefined);
        if (!item || item.tenantId !== tenant.id || item.agentId !== agent.id) throw Errors.NOT_FOUND("No such item");
        return item;
    }

    //-- the agent got its answer (or no longer needs it): its item leaves Need attention (an approval it gave up on, as
    //-- dismissed)
    async closeHelp(caller: AgentCaller, id: string, tx: ITransaction) {
        const item = await this.ownAttention(caller, id, tx);
        if (item.kind !== AttentionKind.HELP && item.kind !== AttentionKind.APPROVAL) throw Errors.NOT_FOUND("No such item");
        if (item.state === AttentionState.OPEN) {
            await this.db.use(Attention, tx).updateById(id, { state: item.kind === AttentionKind.HELP ? AttentionState.ANSWERED : AttentionState.DISMISSED });
            await this.realtime.publish(caller.tenant.id, RealtimeEventType.ATTENTION, { agentId: caller.agent.id, tx });
        }
    }

    //-- the owner's messages on the agent's chat since `after`: a run waiting on the owner reads its answer here
    async ownerReplies({ agent, tenant }: AgentCaller, after: number) {
        const messages = await this.db
            .use(RelayMessage)
            .getRecords({ _and: [{ _eq: { tenantId: tenant.id, threadKey: chatThread(agent.id) } }, { _gt: { createdAt: after } }] }, { order: [{ createdAt: "asc" }], limit: 20 });
        return messages.filter((message) => !!message.fromUserId).map(messageInfo);
    }

    //-- An internal (agent-to-agent) thread's messages to this agent since `after`, oldest first: a turn reads the
    //-- follow-ups whose queue pointers wait behind the one in flight. Only reads: each pointer is still delivered and
    //-- acked as usual. Only messages addressed to the caller, so another agent's thread reads as empty.
    async relaySince({ agent, tenant }: AgentCaller, threadKey: string, after: number) {
        if (isConsoleThread(threadKey)) throw Errors.BAD_USER_INPUT("The console chat is read with chat/replies");
        //-- a project's team chat: everyone on the project reads all of it (people's messages and other agents'), the
        //-- caller's own left out
        const team = teamProjectOf(threadKey);
        if (team) {
            await this.requireReach(tenant.id, agent, [agent.id], team);
            const messages = await this.db
                .use(RelayMessage)
                .getRecords({ _and: [{ _eq: { tenantId: tenant.id, threadKey } }, { _gt: { createdAt: after } }] }, { order: [{ createdAt: "asc" }], limit: RELAY_SINCE_LIMIT });
            return messages.filter((message) => message.fromAgentId !== agent.id).map(messageInfo);
        }
        const messages = await this.db.use(RelayMessage).getRecords(
            { _and: [{ _eq: { tenantId: tenant.id, threadKey } }, { _in: { toAgentIds: [agent.id] } }, { _gt: { createdAt: after } }] },
            { order: [{ createdAt: "asc" }], limit: RELAY_SINCE_LIMIT },
        );
        return messages.filter((message) => !!message.fromAgentId && message.fromAgentId !== agent.id && message.toAgentIds.includes(agent.id)).map(messageInfo);
    }

    //-- A file that came with a message on the internal channel (docs/internal-channel-plan.md §3): a read link into the
    //-- sending agent's folder, for the message's sender and the agents it was for, and only for one of its files.
    async relayFileUrl({ agent, tenant }: AgentCaller, messageId: string, objectKey: string) {
        const message = await this.db.use(RelayMessage).getById(messageId).catch(() => undefined);
        const team = message && teamProjectOf(message.threadKey);
        if (!message || message.tenantId !== tenant.id || (!message.fromAgentId && !team)) throw Errors.NOT_FOUND("Message not found");
        //-- a team chat's files: everyone on the project; a person's are in the folder of the first agent it went to
        if (team) await this.requireReach(tenant.id, agent, [agent.id], team);
        else if (message.fromAgentId !== agent.id && !message.toAgentIds.includes(agent.id)) throw Errors.ACCESS_DENIED("Only the agents a message is between read its files");
        if (!message.fileKeys?.includes(objectKey)) throw Errors.BAD_USER_INPUT("Not a file of this message");
        return await this.space.link(tenant, await this.requireChatAgent(tenant.id, message.fromAgentId ?? message.toAgentIds[0]), objectKey, "read");
    }

    //-- one page of the chat, newest first from `before` (inclusive: a message at the same time as the oldest shown isn't
    //-- skipped; the console drops the ones it has); returned oldest first
    async chatHistory(tenantId: string, agentId: string, before?: number) {
        await this.requireChatAgent(tenantId, agentId);
        const messages = await this.db
            .use(RelayMessage)
            .getRecords(
                { _and: [{ _eq: { tenantId, threadKey: chatThread(agentId) } }, ...(before ? [{ _lte: { createdAt: before } }] : [])] },
                { order: [{ createdAt: "desc" }], limit: CHAT_PAGE_SIZE + 1 },
            );
        return { messages: messages.slice(0, CHAT_PAGE_SIZE).reverse().map(messageInfo), hasMore: messages.length > CHAT_PAGE_SIZE };
    }

    //-- the owner writes to the agent: one relay message, a pointer on the agent's queue
    async sendFromOwner(tenantId: string, userId: string, agentId: string, body: SendChatBody, tx: ITransaction) {
        await this.requireChatAgent(tenantId, agentId);
        const existing = await this.db.use(RelayMessage, tx).getOne({ _eq: { tenantId, dedupeKey: body.dedupeKey } });
        if (existing) return messageInfo(existing);
        const threadKey = chatThread(agentId);
        const message = await this.db.use(RelayMessage, tx).createOne({ tenantId, threadKey, fromUserId: userId, toAgentIds: [agentId], dedupeKey: body.dedupeKey, envelope: body.envelope });
        await this.deliver({ tenantId, agentId, kind: InboxItemKind.MESSAGE, itemId: message.id, groupId: groupOf(`${tenantId}/${threadKey}`) }, tx);
        //-- the owner answered in the chat the help request points to: it leaves Need attention
        const help = await this.db.use(Attention, tx).getOne({ _eq: { tenantId, agentId, kind: AttentionKind.HELP, state: AttentionState.OPEN } }, { projection: ["id"] });
        if (help) {
            await this.db.use(Attention, tx).updateById(help.id, { state: AttentionState.ANSWERED });
            await this.realtime.publish(tenantId, RealtimeEventType.ATTENTION, { agentId, tx });
        }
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
            //-- Pointers are sent after their item is committed, so an item not found is gone. Messages and reviews come
            //-- from an outbox row kept until acknowledged: no row means this pointer is a spare (the item was already
            //-- acknowledged); a row held under a live lease means another pointer is being handled.
            let delivery: InboxDelivery | undefined;
            if (pointer.kind !== InboxItemKind.TASK) {
                if (pointer.delivery) {
                    delivery = await this.db.use(InboxDelivery).getById(pointer.delivery).catch(() => undefined);
                    if (!delivery || delivery.agentId !== agent.id || delivery.kind !== pointer.kind || delivery.itemId !== pointer.id) {
                        await drop();
                        continue;
                    }
                }
                const held = await this.db.use(InboxLease).getOne({ _eq: { agentId: agent.id, kind: pointer.kind, itemId: pointer.id } }, { projection: ["receiptHandle", "leaseUntil"] });
                if (held && held.leaseUntil > now && held.receiptHandle !== pointer.receiptHandle) {
                    await drop();
                    continue;
                }
            }
            //-- the item is gone or no longer for this agent: its pointer and its outbox row go
            const stale = async () => {
                await drop();
                if (delivery) await this.db.use(InboxDelivery).deleteById(delivery.id);
            };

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
                await this.tasksChanged(task);
                item = { task: taskInfo({ ...task, status: TaskStatus.IN_PROGRESS, attempts: task.attempts + 1 }) };
            } else if (pointer.kind === InboxItemKind.REVIEWED) {
                const task = await this.db.use(Task).getById(pointer.id).catch(() => undefined);
                if (!task || task.tenantId !== tenant.id || task.ownerAgentId !== agent.id) {
                    await stale();
                    continue;
                }
                item = { task: taskInfo(task) };
            } else if (pointer.kind === InboxItemKind.REVIEW) {
                const task = await this.db.use(Task).getById(pointer.id).catch(() => undefined);
                if (!task || task.tenantId !== tenant.id || task.createdByAgentId !== agent.id || task.status !== TaskStatus.REVIEW) {
                    await stale();
                    continue;
                }
                item = { task: taskInfo(task) };
            } else {
                const message = await this.db.use(RelayMessage).getById(pointer.id).catch(() => undefined);
                if (!message || message.tenantId !== tenant.id || !message.toAgentIds.includes(agent.id)) {
                    await stale();
                    continue;
                }
                item = { message: messageInfo(message) };
            }

            //-- a new lease on the same item replaces the old one: its token stops working (fencing)
            await this.db.use(InboxLease).deleteMany({ _eq: { agentId: agent.id, kind: pointer.kind, itemId: pointer.id } });
            await this.db.use(InboxLease).createOne({
                tenantId: tenant.id,
                agentId: agent.id,
                kind: pointer.kind,
                itemId: pointer.id,
                receiptHandle: pointer.receiptHandle,
                leaseToken,
                leaseUntil,
                receiveCount: pointer.receiveCount,
                ...(delivery && { deliveryId: delivery.id, deliveryRound: delivery.round }),
            });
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
        //-- delivered: its outbox row goes (unless the item is due again meanwhile, a newer round), then the pointer
        if (lease.deliveryId) await this.db.use(InboxDelivery).deleteMany({ _eq: { id: lease.deliveryId, round: lease.deliveryRound } });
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
