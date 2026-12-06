import { Data, Field } from "@clairejs/core";

//-- A Telegram thread an agent reports in: a task a person gave it in Telegram (its progress and hand-in go back there).
//-- The messages themselves never reach the platform: the agent's own bot receives them on its computer.
@Data()
export class TelegramThreadRef {
    @Field({ description: "The chat (a person's id for a direct chat, a group's id)", isRequired: true, textLength: 32 })
    chatId!: string;

    @Field({ description: "The message the work was asked in: the agent replies to it", isRequired: true, textLength: 32 })
    rootId!: string;

    @Field({ description: "The forum topic, in a group with topics", textLength: 32 })
    topicId?: string;

    @Field({ description: "The agent's Telegram app it was asked on", textLength: 64 })
    connector?: string;
}
