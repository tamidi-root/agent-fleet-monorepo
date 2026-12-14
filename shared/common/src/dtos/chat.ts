import { Data, DataType, ElementDto, Enum, Field } from "@clairejs/core";

import { AgentStatus } from "../agent";
import { Role } from "../roles";

import { Envelope } from "../crypto/envelope";
import { AgentKeyInfo } from "./agent-key";
import { RuntimeMessage } from "./agent-runtime";

//-- the chat is read a page at a time, newest first: one page is this many messages
export const CHAT_PAGE_SIZE = 20;

@Data()
export class ChatHistoryQuery {
    @Field({ description: "Only messages sent at or before this time (the oldest one shown); unset: the newest page. A message at exactly this time comes again: skip the ones already shown", isTimestamp: true })
    before?: number;
}

@Data()
export class ChatHistoryResponse {
    @Field({ description: "One page, oldest first", isRequired: true, ...ElementDto(RuntimeMessage), vectorProps: { elementDataType: DataType.OBJECT } })
    messages!: RuntimeMessage[];

    @Field({ description: "Older messages are left", isRequired: true })
    hasMore!: boolean;

    @Field({ description: "The agent's keys in use, to verify what it wrote and to seal for it", isRequired: true, ...ElementDto(AgentKeyInfo), vectorProps: { elementDataType: DataType.OBJECT } })
    keys!: AgentKeyInfo[];
}

@Data()
export class SendChatBody {
    @Field({ isRequired: true, textLength: 128 })
    dedupeKey!: string;

    @Field({ description: "ChatContent sealed for the agent and the tenant key; context contentContext.relay(…)", isRequired: true, ...ElementDto(Envelope) })
    envelope!: Envelope;
}

@Data()
export class ChatFileBody {
    @Field({ description: "Bytes of the encrypted file", isRequired: true, rangeProps: { min: 1, max: 21 * 1024 * 1024 } })
    size!: number;
}

@Data()
export class ChatFileUpload {
    @Field({ isRequired: true })
    objectKey!: string;

    @Field({ description: "PUT the encrypted bytes here", isRequired: true })
    url!: string;

    @Field({ isRequired: true, isTimestamp: true })
    expiresAt!: number;
}

@Data()
export class ChatFileUrlBody {
    @Field({ isRequired: true, textLength: 64 })
    objectKey!: string;
}

@Data()
export class ChatFileUrl {
    @Field({ isRequired: true })
    url!: string;

    @Field({ isRequired: true, isTimestamp: true })
    expiresAt!: number;
}

@Data()
export class ChatReadBody {
    @Field({ description: "The chat panel just opened: the agent is told to get ready, a message is likely soon" })
    opened?: boolean;
}

@Data()
export class ChatUnread {
    @Field({ isRequired: true })
    agentId!: string;

    @Field({ description: "The agent's messages in the console chat since this person last read it", isRequired: true })
    count!: number;
}

@Data()
export class ChatUnreadResponse {
    @Field({ description: "Agents with unread messages only", isRequired: true, ...ElementDto(ChatUnread), vectorProps: { elementDataType: DataType.OBJECT } })
    agents!: ChatUnread[];
}

@Data()
export class AgentPresence {
    @Field({ description: "Its wake socket is connected: the agent is running now", isRequired: true })
    online!: boolean;

    @Field({ description: "When its runtime last reported to the platform", isTimestamp: true })
    seenAt?: number;
}

@Data()
export class ChatTypingBody {
    @Field({ description: "The agent started (true) or stopped writing its reply in the console chat", isRequired: true })
    typing!: boolean;

    @Field({ description: "Where it writes: a project's team chat thread; unset: its console chat", textLength: 128 })
    threadKey?: string;
}

//-- a project's team chat (design/focus-mode-plan.md) ------------------------------------------------------------------

@Data()
export class TeamChatMember {
    @Field({ isRequired: true })
    id!: string;

    @Field({ isRequired: true })
    name!: string;

    @Field({ isRequired: true, ...Enum(Role) })
    role!: Role;

    @Field({ isRequired: true, ...Enum(AgentStatus) })
    status!: AgentStatus;
}

@Data()
export class TeamChatHistoryResponse {
    @Field({ description: "One page, oldest first", isRequired: true, ...ElementDto(RuntimeMessage), vectorProps: { elementDataType: DataType.OBJECT } })
    messages!: RuntimeMessage[];

    @Field({ description: "Older messages are left", isRequired: true })
    hasMore!: boolean;

    @Field({ description: "Who is on the chat now: the secretary, the PM, the engineers", isRequired: true, ...ElementDto(TeamChatMember), vectorProps: { elementDataType: DataType.OBJECT } })
    members!: TeamChatMember[];

    @Field({ description: "The agent last @tagged on this chat, kept by the server: an untagged message goes to it (the PM when unset)" })
    lastTaggedId?: string;

    @Field({ description: "The keys in use of every agent who wrote on the page or is on the chat: to verify and to seal for them", isRequired: true, ...ElementDto(AgentKeyInfo), vectorProps: { elementDataType: DataType.OBJECT } })
    keys!: AgentKeyInfo[];
}

@Data()
export class SendTeamChatBody {
    @Field({ isRequired: true, textLength: 128 })
    dedupeKey!: string;

    @Field({ isRequired: true, ...ElementDto(Envelope) })
    envelope!: Envelope;

    @Field({ description: "The agents it @mentions: they get it (none: the PM)", isRequired: true, vectorProps: { elementDataType: DataType.STRING } })
    mentionAgentIds!: string[];

    @Field({ description: "Its files' object keys (chat/<random>, uploaded to the folder of the first agent it goes to)", vectorProps: { elementDataType: DataType.STRING } })
    fileKeys?: string[];
}

@Data()
export class TeamChatFileBody {
    @Field({ isRequired: true })
    size!: number;

    @Field({ description: "The first agent the message goes to: the file is kept in its folder", isRequired: true })
    agentId!: string;
}

@Data()
export class TeamChatFileUrlBody {
    @Field({ isRequired: true })
    messageId!: string;

    @Field({ isRequired: true, textLength: 64 })
    objectKey!: string;
}

@Data()
export class TeamChatUnread {
    @Field({ isRequired: true })
    projectId!: string;

    @Field({ description: "The agents' messages in the team chat since this person last read it", isRequired: true })
    count!: number;
}

@Data()
export class TeamChatUnreadResponse {
    @Field({ description: "Projects with unread messages only", isRequired: true, ...ElementDto(TeamChatUnread), vectorProps: { elementDataType: DataType.OBJECT } })
    projects!: TeamChatUnread[];
}
