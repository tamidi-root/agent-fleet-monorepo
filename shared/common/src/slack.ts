import { Data, Field } from "@clairejs/core";

//-- Where a Slack message was said (Socket Mode events, design/connectors-plan.md §6.3): ids only, never content.
//-- Its text travels sealed, like any relay message.
@Data()
export class SlackPlace {
    @Field({ description: "The conversation (channel, private channel, DM or group DM)", isRequired: true, textLength: 32 })
    channel!: string;

    @Field({ description: "im, mpim, channel or group", isRequired: true, textLength: 16 })
    channelType!: string;

    @Field({ description: "The message's own ts", isRequired: true, textLength: 32 })
    ts!: string;

    @Field({ description: "The thread it is a reply in (unset: a message of its own, which starts the thread)", textLength: 32 })
    threadTs?: string;

    @Field({ description: "The sender's Slack member id", isRequired: true, textLength: 32 })
    user!: string;
}

//-- A Slack thread an agent reports in (a task given there: its progress and hand-in go back to the thread)
@Data()
export class SlackThreadRef {
    @Field({ isRequired: true, textLength: 32 })
    channel!: string;

    @Field({ isRequired: true, textLength: 32 })
    threadTs!: string;
}

//-- the thread an agent answers in: the message's own thread, or the thread the message starts
export const slackThreadOf = (place: Pick<SlackPlace, "ts" | "threadTs">) => place.threadTs || place.ts;

//-- the relay thread of a Slack thread (never a console thread: Slack messages stay out of the console chat)
export const slackThreadKey = (channel: string, threadTs: string) => `slack:${channel}:${threadTs}`;

export const isSlackThreadKey = (threadKey: string) => threadKey.startsWith("slack:");
