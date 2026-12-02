import { Data, DataType, ElementDto, Field } from "@clairejs/core";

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
