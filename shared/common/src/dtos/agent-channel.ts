import { Data, DataType, ElementDto, Enum, Field } from "@clairejs/core";

import { AgentChannelProvider, AgentChannelScope, AgentChannelStatus } from "../agent-channel";
import { Envelope } from "../crypto/envelope";

//-- An agent's own chat channels, on its page (console) and for its runtime (design/chat-socket-plan.md §9).

@Data()
export class AgentChannelInfo {
    @Field({ isRequired: true })
    id!: string;

    @Field({ isRequired: true })
    ref!: string;

    @Field({ isRequired: true, ...Enum(AgentChannelProvider) })
    provider!: AgentChannelProvider;

    @Field({ isRequired: true, ...Enum(AgentChannelScope) })
    scope!: AgentChannelScope;

    @Field({ description: "With scope PROJECTS", isRequired: true, vectorProps: { elementDataType: DataType.STRING } })
    projectIds!: string[];

    @Field({ isRequired: true, ...Enum(AgentChannelStatus) })
    status!: AgentChannelStatus;

    @Field({ isTimestamp: true })
    connectedAt?: number;

    @Field({})
    error?: string;

    @Field({})
    handle?: string;

    @Field({})
    workspace?: string;

    @Field({ description: "Sealed; context contentContext.agentChannel(tenant, agent, ref)", isRequired: true, ...ElementDto(Envelope) })
    secret!: Envelope;

    @Field({ description: "Who may write to the bot, sealed; context contentContext.agentChannelAccess(tenant, agent, ref). Unset: anyone", ...ElementDto(Envelope) })
    access?: Envelope;
}

@Data()
export class AgentChannelListResponse {
    @Field({ isRequired: true, ...ElementDto(AgentChannelInfo), vectorProps: { elementDataType: DataType.OBJECT } })
    channels!: AgentChannelInfo[];
}

@Data()
export class CreateAgentChannelBody {
    @Field({ description: "Random id, 16–32 base64url characters, chosen before sealing", isRequired: true, textLength: 32 })
    ref!: string;

    @Field({ isRequired: true, ...Enum(AgentChannelProvider) })
    provider!: AgentChannelProvider;

    @Field({ isRequired: true, ...Enum(AgentChannelScope) })
    scope!: AgentChannelScope;

    @Field({ description: "With scope PROJECTS: some of the agent's projects", vectorProps: { elementDataType: DataType.STRING, maxLength: 100 } })
    projectIds?: string[];

    @Field({ description: "SlackChannelSecret, LarkChannelSecret, TelegramChannelSecret or GoogleChatChannelSecret, sealed in the browser", isRequired: true, ...ElementDto(Envelope) })
    secret!: Envelope;

    @Field({ description: "AgentChannelAccess, sealed in the browser under the channel's ref", ...ElementDto(Envelope) })
    access?: Envelope;
}

//-- its projects, or new credentials (the agent's computer connects again)
@Data()
export class UpdateAgentChannelBody {
    @Field({ ...Enum(AgentChannelScope) })
    scope?: AgentChannelScope;

    @Field({ vectorProps: { elementDataType: DataType.STRING, maxLength: 100 } })
    projectIds?: string[];

    @Field({ description: "Sealed under the channel's ref", ...ElementDto(Envelope) })
    secret?: Envelope;

    @Field({ description: "Who may write to the bot, sealed under the channel's ref (empty lists: anyone)", ...ElementDto(Envelope) })
    access?: Envelope;
}

@Data()
export class AgentChannelParam {
    @Field({ isRequired: true })
    id!: string;

    @Field({ isRequired: true })
    channelId!: string;
}

//-- the agent's computer: how its connection to the channel is
@Data()
export class ReportAgentChannelBody {
    @Field({ isRequired: true, ...Enum(AgentChannelStatus) })
    status!: AgentChannelStatus;

    @Field({ description: "Why it failed (a category, never content)", textLength: 64 })
    error?: string;

    @Field({ description: "The bot's name as people see it", textLength: 128 })
    handle?: string;

    @Field({ description: "The Slack workspace or Lark organization's name", textLength: 128 })
    workspace?: string;
}
