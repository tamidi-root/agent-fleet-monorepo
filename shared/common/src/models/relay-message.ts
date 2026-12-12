import { AbstractModel, Column, DataType, FK, Index, Model } from "@clairejs/core";

import type { Envelope } from "../crypto/envelope";
import { Tenant } from "./tenant";

//-- A message on the internal relay (design/agent-runtime-plan.md §9): agent ↔ agent, console ↔ agent, Slack → agent. Stored once;
//-- each recipient gets a pointer on its queue. The body is an envelope for the recipients and the tenant key, signed
//-- by the sender; who, when, the thread and its files' object keys stay in the clear.
@Model()
@Index([["tenantId", 1], ["threadKey", 1]])
@Index([["tenantId", 1], ["dedupeKey", 1]], { unique: true, ifExist: ["dedupeKey"] })
export class RelayMessage extends AbstractModel {
    @Column({ isRequired: true, ...FK({ model: Tenant }) })
    tenantId!: string;

    @Column({ description: "Conversation it belongs to (a task id, or a thread the sender chose)", isRequired: true, textLength: 128 })
    threadKey!: string;

    @Column({ description: "Sending agent" })
    fromAgentId?: string;

    @Column({ description: "Sending person (user id), from the console" })
    fromUserId?: string;

    @Column({ isRequired: true, vectorProps: { elementDataType: DataType.STRING } })
    toAgentIds!: string[];

    @Column({ description: "People it is for (user ids): the console reads them, no queue", vectorProps: { elementDataType: DataType.STRING } })
    toUserIds?: string[];

    @Column({})
    projectId?: string;

    @Column({ description: "A team chat message: the agents it @mentions (they get it; none: the project's PM)", vectorProps: { elementDataType: DataType.STRING } })
    mentionAgentIds?: string[];

    @Column({})
    taskId?: string;

    @Column({ description: "The sender's idempotency key (outbox)", textLength: 128 })
    dedupeKey?: string;

    @Column({ isRequired: true, dataType: DataType.OBJECT })
    envelope!: Envelope;

    @Column({ description: "Its files' object keys (chat/<random>, in the sending agent's folder): what its recipients may read", vectorProps: { elementDataType: DataType.STRING } })
    fileKeys?: string[];
}
