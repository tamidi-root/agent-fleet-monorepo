import { AbstractModel, Column, Enum, FK, Index, Model } from "@clairejs/core";

import { Tenant } from "./tenant";

//-- What an activity is about. Names are only labels (a removed computer's name can be reused), so the
//-- record is identified by objectType + objectId.
export enum ActivityObjectType {
    COMPUTER = "COMPUTER",
    AGENT = "AGENT",
    PROJECT = "PROJECT",
    CONNECTOR = "CONNECTOR",
}

export enum ActivityStatus {
    RUNNING = "RUNNING",
    DONE = "DONE",
    WAITING = "WAITING", //-- waiting on the owner
}

//-- One line in the activity feed. Append-only.
@Model()
@Index([
    ["tenantId", 1],
    ["createdAt", -1],
])
export class Activity extends AbstractModel {
    @Column({ isRequired: true, ...FK({ model: Tenant }) })
    tenantId!: string;

    @Column({ description: "Agent that acted; unset = the owner or the system" })
    agentId?: string;

    @Column({ description: "Display name of the actor", textLength: 128 })
    actor?: string;

    @Column({ description: "User id of the member who acted; unset = an agent or the system" })
    actorUserId?: string;

    @Column({ description: "What happened, e.g. hired, created project", isRequired: true, textLength: 64 })
    verb!: string;

    @Column({ description: "What it happened to, e.g. a branch, a PR, an agent; display name at the time", textLength: 256 })
    object?: string;

    @Column({ ...Enum(ActivityObjectType) })
    objectType?: ActivityObjectType;

    @Column({ description: "Id of the record the activity is about" })
    objectId?: string;

    @Column({})
    projectId?: string;

    @Column({ isRequired: true, ...Enum(ActivityStatus) })
    status!: ActivityStatus;
}

export enum AttentionKind {
    APPROVAL = "APPROVAL",
    QUESTION = "QUESTION",
    BUDGET = "BUDGET",
    SETUP = "SETUP",
    //-- an agent needs a person for a step (a captcha, a code only a person gets): the details and the answer are in its chat
    HELP = "HELP",
    //-- a monthly bill is due (title: which, how much, when); closed when it's paid
    BILL = "BILL",
}

export enum AttentionState {
    OPEN = "OPEN",
    APPROVED = "APPROVED",
    REJECTED = "REJECTED",
    ANSWERED = "ANSWERED",
    DISMISSED = "DISMISSED",
}

//-- Something only the owner can decide; agents wait on it.
@Model()
@Index([
    ["tenantId", 1],
    ["state", 1],
])
export class Attention extends AbstractModel {
    @Column({ isRequired: true, ...FK({ model: Tenant }) })
    tenantId!: string;

    @Column({ isRequired: true, ...Enum(AttentionKind) })
    kind!: AttentionKind;

    @Column({ isRequired: true, ...Enum(AttentionState) })
    state!: AttentionState;

    @Column({ isRequired: true, textLength: 256 })
    title!: string;

    @Column({ textLength: 2048 })
    body?: string;

    @Column({ description: "Agent that asked; unset = the system" })
    agentId?: string;

    @Column({})
    projectId?: string;

    @Column({ description: "The owner's answer or comment", textLength: 2048 })
    reply?: string;
}
