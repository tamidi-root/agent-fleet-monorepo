import { AbstractModel, Column, DataType, Enum, FK, Index, Model } from "@clairejs/core";

import type { Envelope } from "../crypto/envelope";
import type { LarkThreadRef } from "../lark";
import type { SlackThreadRef } from "../slack";
import type { TelegramThreadRef } from "../telegram";
import type { GoogleChatThreadRef } from "../google-chat";
import type { OutsideGiver } from "../task-giver";
import { Agent } from "./agent";
import { Project } from "./project";
import { Tenant } from "./tenant";

//-- design/agent-runtime-design.md §3–§4: work with inputs and acceptance (never lost), and the questions, decisions
//-- and help requests it waits on.
export enum TaskKind {
    WORK = "WORK",
    QUESTION = "QUESTION", //-- to another agent (teammate or PM)
    DECISION = "DECISION", //-- to a person, through the secretary
    HELP = "HELP", //-- a step only a person can do (design §4.1)
}

//-- design/task-loop-plan.md §3: the hop a piece of work sits at, each with its own "clear" and "done" (in skills).
//-- Set by the backend when the task is created, from the giver's and receiver's roles at that moment.
export enum TaskLevel {
    REQUEST = "REQUEST", //-- owner → secretary
    ORDER = "ORDER", //-- owner or secretary → PM
    WORK_ITEM = "WORK_ITEM", //-- PM → engineer
}

export enum TaskStatus {
    READY = "READY",
    IN_PROGRESS = "IN_PROGRESS", //-- leased by its owner agent
    WAITING = "WAITING", //-- on other tasks (waitingOn)
    BLOCKED = "BLOCKED", //-- a person is needed somewhere up the chain
    REVIEW = "REVIEW", //-- the owner finished; the completion check decides
    DONE = "DONE",
    FAILED = "FAILED",
    CANCELLED = "CANCELLED", //-- the tenant owner dropped it (with its open subtasks); on the list, not the board
}

//-- an attempt stopped when the agent's monthly budget ran out: the task is BLOCKED with this reason until the tenant owner
//-- continues it (another attempt) from the console
export const BUDGET_CAP_REASON = "budget-cap";

export const OPEN_TASK_STATUSES = [TaskStatus.READY, TaskStatus.IN_PROGRESS, TaskStatus.WAITING, TaskStatus.BLOCKED, TaskStatus.REVIEW];

//-- The platform keeps the structure in the clear (who, status, what it waits on, deadlines) and the content sealed:
//-- title, inputs, acceptance, progress and outputs are envelopes for the owner, the creator and the tenant key
//-- (design/encryption-plan.md §6).
@Model()
@Index([["tenantId", 1], ["status", 1]])
@Index([["ownerAgentId", 1], ["status", 1]])
@Index([["waitingOn", 1]])
@Index([["projectId", 1], ["createdAt", -1]])
@Index([["projectId", 1], ["tags", 1]])
@Index([["ref", 1]], { unique: true })
export class Task extends AbstractModel {
    @Column({ isRequired: true, ...FK({ model: Tenant }) })
    tenantId!: string;

    @Column({ description: "Random id chosen by the writer; the content's envelope context is bound to it", isRequired: true, textLength: 32 })
    ref!: string;

    @Column({ ...FK({ model: Project }) })
    projectId?: string;

    @Column({ isRequired: true, ...Enum(TaskKind) })
    kind!: TaskKind;

    @Column({ isRequired: true, ...Enum(TaskStatus) })
    status!: TaskStatus;

    @Column({ description: "The agent doing it (unset for a person's decision or help request)", ...FK({ model: Agent }) })
    ownerAgentId?: string;

    @Column({ description: "The person a decision or help request is for (user id)" })
    ownerUserId?: string;

    @Column({ description: "Agent that created it" })
    createdByAgentId?: string;

    @Column({ description: "Person that created it (user id)" })
    createdByUserId?: string;

    @Column({ description: "Task this one is part of" })
    parentId?: string;

    @Column({ description: "The project's features it is about (plain, not sealed: the board filters by them)", vectorProps: { elementDataType: DataType.STRING } })
    tags?: string[];

    @Column({ description: "Tasks it waits on (questions, decisions, help requests)", vectorProps: { elementDataType: DataType.STRING } })
    waitingOn?: string[];

    @Column({ description: "Title, inputs and acceptance (envelope)", isRequired: true, dataType: DataType.OBJECT })
    content!: Envelope;

    @Column({ description: "The latest checkpoint (envelope)", dataType: DataType.OBJECT })
    progress?: Envelope;

    @Column({ description: "Outputs: answer, report, PR links (envelope)", dataType: DataType.OBJECT })
    outputs?: Envelope;

    @Column({ description: "Why it failed or is blocked (a category, not content)", textLength: 64 })
    reason?: string;

    @Column({ description: "Fences a lease: calls with an older token are refused", textLength: 64 })
    leaseToken?: string;

    @Column({ isTimestamp: true })
    leaseUntil?: number;

    @Column({ isRequired: true })
    attempts!: number;

    @Column({ description: "Last time a pointer was put on the owner's queue", isTimestamp: true })
    queuedAt?: number;

    @Column({ description: "The giver's expected deadline", isTimestamp: true })
    deadline?: number;

    @Column({ description: "WORK only: request, order or work item (design/task-loop-plan.md §3)", ...Enum(TaskLevel) })
    level?: TaskLevel;

    @Column({ description: "The receiver's own expected finish (re-estimates are task events)", isTimestamp: true })
    estimate?: number;

    @Column({ description: "Times the giver sent it back after a review" })
    reopens?: number;

    @Column({ description: "Last hand-in for review", isTimestamp: true })
    handedInAt?: number;

    @Column({ description: "The message this task was recorded from: the owner's console chat (the owner is its giver), or an agent's internal relay message (that agent is its giver)" })
    fromMessageId?: string;

    @Column({ description: "Given in Slack: the thread the agent reports back in", dataType: DataType.OBJECT })
    slackThread?: SlackThreadRef;

    @Column({ description: "Given in Lark: the thread the agent reports back in", dataType: DataType.OBJECT })
    larkThread?: LarkThreadRef;

    @Column({ description: "Given in Telegram: the thread the agent reports back in", dataType: DataType.OBJECT })
    telegramThread?: TelegramThreadRef;

    @Column({ description: "Given in Google Chat: the thread the agent reports back in", dataType: DataType.OBJECT })
    googleChatThread?: GoogleChatThreadRef;

    @Column({ description: "Given by a person outside the platform (Slack, Lark, Telegram, Google Chat, email): no createdBy; the agent doing it records their review", dataType: DataType.OBJECT })
    giver?: OutsideGiver;

    @Column({ isTimestamp: true })
    doneAt?: number;
}
