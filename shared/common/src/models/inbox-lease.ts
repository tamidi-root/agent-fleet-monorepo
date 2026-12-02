import { AbstractModel, Column, Enum, Index, Model } from "@clairejs/core";

export enum InboxItemKind {
    TASK = "TASK",
    MESSAGE = "MESSAGE",
    REVIEW = "REVIEW", //-- a task this agent gave was handed in: review it (no task lease; acknowledge when reviewed)
    REVIEWED = "REVIEWED", //-- the giver reviewed a task this agent did: read the review, keep the lesson
}

//-- A received queue item, held by an agent (design/agent-runtime-design.md §2). The SQS receipt handle stays here, on
//-- the server; the agent gets the lease token only, and calls with an expired or replaced token are refused (fencing).
@Model()
@Index([["leaseToken", 1]], { unique: true })
@Index([["agentId", 1]])
export class InboxLease extends AbstractModel {
    @Column({ isRequired: true })
    tenantId!: string;

    @Column({ isRequired: true })
    agentId!: string;

    @Column({ isRequired: true, ...Enum(InboxItemKind) })
    kind!: InboxItemKind;

    @Column({ isRequired: true })
    itemId!: string;

    @Column({ isRequired: true, textLength: 2048 })
    receiptHandle!: string;

    @Column({ isRequired: true, textLength: 64 })
    leaseToken!: string;

    @Column({ isRequired: true, isTimestamp: true })
    leaseUntil!: number;

    @Column({ isRequired: true })
    receiveCount!: number;

    @Column({ description: "The outbox row this item came from, and its round: the ack deletes that round only" })
    deliveryId?: string;

    @Column({})
    deliveryRound?: number;
}
