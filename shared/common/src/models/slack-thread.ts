import { AbstractModel, Column, FK, Index, Model } from "@clairejs/core";

import { Agent } from "./agent";
import { Tenant } from "./tenant";

//-- An agent that posted in a Slack thread: later replies in that thread reach it, as they would a person who took
//-- part (design/connectors-plan.md §6.3). Learned from the agent's own messages, which come through Socket Mode too.
@Model()
@Index([["tenantId", 1], ["channel", 1], ["threadTs", 1], ["agentId", 1]], { unique: true })
@Index([["agentId", 1]])
export class SlackThread extends AbstractModel {
    @Column({ isRequired: true, ...FK({ model: Tenant }) })
    tenantId!: string;

    @Column({ isRequired: true, textLength: 32 })
    channel!: string;

    @Column({ isRequired: true, textLength: 32 })
    threadTs!: string;

    @Column({ isRequired: true, ...FK({ model: Agent }) })
    agentId!: string;
}
