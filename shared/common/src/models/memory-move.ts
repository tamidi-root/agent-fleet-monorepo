import { AbstractModel, Column, DataType, Enum, FK, Index, Model } from "@clairejs/core";

import { MemoryMoveStatus } from "../memory";
import { Tenant } from "./tenant";

//-- Switching a company's memory storage (platform storage ⇄ its own AWS S3). Every agent folder is copied with
//-- the agents' own sessions on both sides, then the destination becomes the company's storage.
@Model()
@Index([["tenantId", 1]])
export class MemoryMove extends AbstractModel {
    @Column({ isRequired: true, ...FK({ model: Tenant }) })
    tenantId!: string;

    @Column({ isRequired: true, ...Enum(MemoryMoveStatus) })
    status!: MemoryMoveStatus;

    @Column({ description: "Delete the source's copy when done (platform storage only)", isRequired: true })
    deleteSource!: boolean;

    //-- source: the company's storage when the move started
    @Column({ isRequired: true })
    fromProvider!: string;

    @Column({})
    fromBucket?: string;

    @Column({})
    fromLocation?: string;

    @Column({})
    fromPrincipal?: string;

    @Column({})
    fromExtra?: string;

    //-- destination; AWS through the quick-create stack fills these when it reports
    @Column({ isRequired: true })
    toProvider!: string;

    @Column({})
    toBucket?: string;

    @Column({})
    toLocation?: string;

    @Column({})
    toPrincipal?: string;

    @Column({})
    toExtra?: string;

    @Column({ description: "AWS stack that connected the destination", textLength: 512 })
    toStackId?: string;

    @Column({ description: "Hash of the secret that stack holds", textLength: 64 })
    toConnectionHash?: string;

    @Column({ description: "Hash of the one-time token in the quick-create link", textLength: 64 })
    connectTokenHash?: string;

    @Column({ isTimestamp: true })
    connectExpiresAt?: number;

    //-- progress: agents are copied in order, each from the key after the cursor
    @Column({ isRequired: true, vectorProps: { elementDataType: DataType.STRING } })
    agentIds!: string[];

    @Column({ isRequired: true })
    agentIndex!: number;

    @Column({ description: "Last copied key of the current agent, relative to its folder", textLength: 128 })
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
}
