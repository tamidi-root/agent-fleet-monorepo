import { Data, Enum, Field } from "@clairejs/core";

//-- where a person outside the platform gave a task
export enum GiverProvider {
    SLACK = "slack",
    LARK = "lark",
    TELEGRAM = "telegram",
    GOOGLE_CHAT = "gchat",
}

//-- A task's giver who is not a platform user (a colleague on Slack, Lark, Telegram, Google Chat or email): they review it in their thread, and
//-- the agent doing it records their verdict (docs/message-flow-plan.md Phase 6).
@Data()
export class OutsideGiver {
    @Field({ isRequired: true, ...Enum(GiverProvider) })
    provider!: GiverProvider;

    @Field({ description: "Their account on that provider (a Slack, Lark, Telegram or Google Chat user id, or an email address)", isRequired: true, textLength: 256 })
    account!: string;

    @Field({ description: "Their proven email, when known", textLength: 256 })
    email?: string;
}

//-- Who gave a task recorded from a channel: `{ userId }` (a platform user, e.g. the tenant owner proven on the channel),
//-- or `{ provider, account, email? }` (a person outside the platform). One or the other.
@Data()
export class TaskGiverBody {
    @Field({ description: "A platform user who is a member of the company" })
    userId?: string;

    @Field({ ...Enum(GiverProvider) })
    provider?: GiverProvider;

    @Field({ textLength: 256 })
    account?: string;

    @Field({ textLength: 256 })
    email?: string;
}
