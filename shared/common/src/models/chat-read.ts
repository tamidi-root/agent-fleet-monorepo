import { AbstractModel, Column, FK, Index, Model } from "@clairejs/core";

import { Agent } from "./agent";
import { Tenant } from "./tenant";
import { User } from "./user";

//-- When a person last read their console chat with an agent: the agent's messages after it are unread (the red count
//-- on the Message button). One row per person and agent, written when the chat panel is open.
@Model()
@Index(
    [
        ["tenantId", 1],
        ["userId", 1],
        ["agentId", 1],
    ],
    { unique: true },
)
export class ChatRead extends AbstractModel {
    @Column({ isRequired: true, ...FK({ model: Tenant }) })
    tenantId!: string;

    @Column({ isRequired: true, ...FK({ model: User }) })
    userId!: string;

    @Column({ isRequired: true, ...FK({ model: Agent }) })
    agentId!: string;

    @Column({ description: "The agent's messages after this are unread", isRequired: true, isTimestamp: true })
    readAt!: number;
}
