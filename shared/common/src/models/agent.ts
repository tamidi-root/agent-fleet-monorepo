import { AbstractModel, Column, DataType, Enum, FK, Index, Model } from "@clairejs/core";

import { AgentStatus, WindDownIntent } from "../agent";
import { Role } from "../roles";
import type { Envelope } from "../crypto/envelope";
import { Computer } from "./computer";
import { Tenant } from "./tenant";

//-- An agent: identity + memory + credentials (design notes §3). Tenant property.
@Model()
@Index([["tenantId", 1]])
//-- a deleted agent has no email, so its address can be used again
@Index(
    [
        ["tenantId", 1],
        ["email", 1],
    ],
    { unique: true, ifExist: ["email"] },
)
export class Agent extends AbstractModel {
    @Column({ isRequired: true, ...FK({ model: Tenant }) })
    tenantId!: string;

    @Column({ isRequired: true, textLength: 64 })
    name!: string;

    @Column({ description: "Persona, working style and habits", textLength: 2048 })
    personality?: string;

    @Column({ description: "Avatar image, stored key (public/avatars/agent/...)", textLength: 256 })
    avatar?: string;

    @Column({ description: "Fixed at hiring", isRequired: true, ...Enum(Role) })
    role!: Role;

    @Column({ isRequired: true, ...Enum(AgentStatus) })
    status!: AgentStatus;

    @Column({ description: "Mailbox on the company email domain; cleared when the agent is deleted, so it can be reused", textLength: 256 })
    email?: string;

    @Column({ description: "The runtime version the agent last reported", textLength: 32 })
    runtimeVersion?: string;

    @Column({ description: "When the runtime last reported", isTimestamp: true })
    runtimeSeenAt?: number;

    @Column({ description: "Whether the owner gave the mailbox password" })
    hasEmailPassword?: boolean;

    @Column({ description: "The mailbox password as a secret card (MailboxCard): an envelope for the tenant key and this agent", dataType: DataType.OBJECT })
    emailSecret?: Envelope;

    @Column({ description: "Skills pinned at versions, as skillId@version", vectorProps: { elementDataType: DataType.STRING } })
    skills?: string[];

    @Column({ description: "Load the current version of each skill at the next session" })
    autoUpdateSkills?: boolean;

    @Column({ description: "Monthly budget in cents" })
    budgetCents?: number;

    @Column({ description: "Spend this month in cents" })
    spendCents?: number;

    @Column({ description: "What the agent is doing now, one sentence", textLength: 512 })
    activity?: string;

    @Column({ description: "Computer the agent's laptop runs on", ...FK({ model: Computer }) })
    computerId?: string;

    @Column({ description: "When the current computer was assigned", isTimestamp: true })
    computerSince?: number;

    @Column({ description: "When its jobs last changed (added, changed, removed; not a run): its computer fetches them again", isTimestamp: true })
    jobsVersion?: number;

    @Column({ description: "Messages waiting in the inbox" })
    inboxCount?: number;

    @Column({ description: "Winding down: what completes once it has finished its work", ...Enum(WindDownIntent) })
    windDown?: WindDownIntent;

    @Column({ description: "When the wind-down was asked for", isTimestamp: true })
    windDownSince?: number;

    //-- the memory setting the agent was set up with (storage + embedding model); changes only when its memory moves
    @Column({ description: "Memory setting (MemorySetting id)" })
    memorySettingId?: string;

    //-- memory, from the agent's manifest writes (design/memory-settings-plan.md)
    @Column({ description: "Memory snapshot version" })
    memoryVersion?: number;

    @Column({ description: "Memory entries (nodes) in the latest snapshot" })
    memoryNodes?: number;

    @Column({ description: "Bytes of memory in storage at the last measurement" })
    memoryBytes?: number;

    @Column({ description: "When the agent last wrote its memory manifest", isTimestamp: true })
    memorySyncedAt?: number;

    //-- after Give computer the owner's browser re-seals the memory for the new key (design/encryption-plan.md §4)
    @Column({ description: "The agent key its memory in storage is readable by (the key that wrote it last, or the one it was handed over to)", textLength: 64 })
    memoryKeyId?: string;

    @Column({ description: "When a deleted agent's memory was deleted from platform storage", isTimestamp: true })
    memoryPurgedAt?: number;

    @Column({ isTimestamp: true })
    deletedAt?: number;

    @Column({ isTimestamp: true })
    lastActiveAt?: number;
}
