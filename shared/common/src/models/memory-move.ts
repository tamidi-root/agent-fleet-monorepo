import { AbstractModel, Column, Enum, FK, Index, Model } from "@clairejs/core";

import { MemoryMoveStatus } from "../memory";
import { Agent } from "./agent";
import { Tenant } from "./tenant";

//-- Moving one agent's memory to the company's default storage (Agent → Memory tab). The agent's folder is copied
//-- with that agent's sessions on both sides, then the agent points at a setting with the new storage and its own
//-- embedding model.
@Model()
@Index([["tenantId", 1]])
@Index([["agentId", 1]])
export class MemoryMove extends AbstractModel {
    @Column({ isRequired: true, ...FK({ model: Tenant }) })
    tenantId!: string;

    @Column({ isRequired: true, ...FK({ model: Agent }) })
    agentId!: string;

    @Column({ isRequired: true, ...Enum(MemoryMoveStatus) })
    status!: MemoryMoveStatus;

    @Column({ description: "Delete the source's copy when done (platform storage only)", isRequired: true })
    deleteSource!: boolean;

    @Column({ description: "The agent's setting when the move started (MemorySetting id)", isRequired: true })
    fromSettingId!: string;

    @Column({ description: "The company's default when the move started: its storage is the destination (MemorySetting id)", isRequired: true })
    toSettingId!: string;

    @Column({ description: "Last copied key, relative to the agent's folder", textLength: 128 })
    cursor?: string;

    @Column({ isRequired: true })
    copiedObjects!: number;

    @Column({ isRequired: true })
    copiedBytes!: number;

    @Column({ description: "A run holds the move until then, so two runs never copy at once", isTimestamp: true })
    leaseUntil?: number;

    @Column({ textLength: 512 })
    error?: string;

    @Column({ isTimestamp: true })
    finishedAt?: number;

    @Column({ description: "The owner dismissed the finished move's notice", isTimestamp: true })
    dismissedAt?: number;
}
