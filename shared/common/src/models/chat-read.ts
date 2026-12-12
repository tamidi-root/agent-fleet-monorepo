import { AbstractModel, Column, FK, Index, Model } from "@clairejs/core";

import { Agent } from "./agent";
import { Project } from "./project";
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

//-- When a person last read a project's team chat (design/focus-mode-plan.md): the agents' messages after it are unread
//-- (the count by the project in Focus Mode's side panel). One row per person and project, written while the chat is open.
@Model()
@Index(
    [
        ["tenantId", 1],
        ["userId", 1],
        ["projectId", 1],
    ],
    { unique: true },
)
export class TeamChatRead extends AbstractModel {
    @Column({ isRequired: true, ...FK({ model: Tenant }) })
    tenantId!: string;

    @Column({ isRequired: true, ...FK({ model: User }) })
    userId!: string;

    @Column({ isRequired: true, ...FK({ model: Project }) })
    projectId!: string;

    @Column({ description: "The agents' messages after this are unread", isRequired: true, isTimestamp: true })
    readAt!: number;
}
