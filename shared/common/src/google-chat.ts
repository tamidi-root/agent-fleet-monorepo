import { Data, Field } from "@clairejs/core";

//-- A Google Chat thread an agent reports in: a task a person gave it in Google Chat (its progress and hand-in go back there).
//-- The messages themselves never reach the platform: the agent's computer pulls its app's Pub/Sub subscription.
@Data()
export class GoogleChatThreadRef {
    @Field({ description: "The space (spaces/…): a direct message with the app, or a space it was mentioned in", isRequired: true, textLength: 128 })
    space!: string;

    @Field({ description: "The thread (spaces/…/threads/…): the agent replies in it", textLength: 256 })
    thread?: string;

    @Field({ description: "The message the work was asked in (spaces/…/messages/…)", isRequired: true, textLength: 256 })
    rootId!: string;

    @Field({ description: "The agent's Google Chat app it was asked on", textLength: 64 })
    connector?: string;
}
