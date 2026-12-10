import { AbstractModel, Column, DataType, Enum, FK, Index, Model } from "@clairejs/core";

import { AgentChannelProvider, AgentChannelScope, AgentChannelStatus } from "../agent-channel";
import type { Envelope } from "../crypto/envelope";
import { Agent } from "./agent";
import { Tenant } from "./tenant";

//-- An agent's own chat channel: its Slack, Lark, Telegram or Google Chat app (design/chat-socket-plan.md §9.1). Status is reported by the
//-- agent's computer; the credentials are sealed for the tenant key and this agent.
@Model()
@Index([["tenantId", 1]])
@Index([["agentId", 1]])
@Index([["ref", 1]], { unique: true })
export class AgentChannel extends AbstractModel {
    @Column({ isRequired: true, ...FK({ model: Tenant }) })
    tenantId!: string;

    @Column({ isRequired: true, ...FK({ model: Agent }) })
    agentId!: string;

    @Column({ description: "Random id chosen in the browser; the secret's context is bound to it", isRequired: true, textLength: 32 })
    ref!: string;

    @Column({ isRequired: true, ...Enum(AgentChannelProvider) })
    provider!: AgentChannelProvider;

    @Column({ description: "Which of the agent's projects its messages are about", isRequired: true, ...Enum(AgentChannelScope) })
    scope!: AgentChannelScope;

    @Column({ description: "With scope PROJECTS: the projects", vectorProps: { elementDataType: DataType.STRING } })
    projectIds?: string[];

    @Column({ isRequired: true, ...Enum(AgentChannelStatus) })
    status!: AgentChannelStatus;

    @Column({ isTimestamp: true })
    connectedAt?: number;

    @Column({ description: "Why it failed (a category, never content)", textLength: 64 })
    error?: string;

    @Column({ description: "The bot's name as people see it, reported by the agent's computer", textLength: 128 })
    handle?: string;

    @Column({ description: "The Slack workspace, Lark organization or Google Cloud project, reported by the agent's computer", textLength: 128 })
    workspace?: string;

    @Column({ description: "The app's credentials (SlackChannelSecret, LarkChannelSecret, TelegramChannelSecret, GoogleChatChannelSecret), sealed; context contentContext.agentChannel", isRequired: true, dataType: DataType.OBJECT })
    secret!: Envelope;

    @Column({ description: "Who may write to the bot (AgentChannelAccess), sealed; context contentContext.agentChannelAccess. Unset: anyone", dataType: DataType.OBJECT })
    access?: Envelope;
}
