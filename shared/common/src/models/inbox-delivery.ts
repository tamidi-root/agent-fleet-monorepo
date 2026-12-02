import { AbstractModel, Column, Enum, Index, Model } from "@clairejs/core";

import { InboxItemKind } from "./inbox-lease";

//-- The outbox of an agent's inbox: one row per item an agent must still get (a message, a task to review, a review of
//-- its work), written in the same transaction as the item and deleted only when the agent acknowledges it. The queue
//-- pointer is a wake-up only: sent after the commit, and sent again by the sweeper while the row is there, so an item
//-- is never lost to a failed send, a crash between the commit and the send, or a pointer that went to the dead letters.
//-- (Tasks don't need one: a ready task is its own outbox.)
@Model()
@Index([["agentId", 1], ["kind", 1], ["itemId", 1]], { unique: true })
@Index([["queuedAt", 1]])
export class InboxDelivery extends AbstractModel {
    @Column({ isRequired: true })
    tenantId!: string;

    @Column({ isRequired: true })
    agentId!: string;

    @Column({ isRequired: true, ...Enum(InboxItemKind) })
    kind!: InboxItemKind;

    @Column({ isRequired: true })
    itemId!: string;

    @Column({ description: "The queue's FIFO group (items of one thread in order)", isRequired: true, textLength: 128 })
    groupId!: string;

    @Column({ description: "When a pointer was last put on the agent's queue (0: not yet)", isRequired: true, isTimestamp: true })
    queuedAt!: number;

    @Column({ description: "Pointers sent so far", isRequired: true })
    sends!: number;

    @Column({ description: "Bumped when the same item is due again (a new review of the same task): an ack of an older round keeps the row", isRequired: true })
    round!: number;
}
