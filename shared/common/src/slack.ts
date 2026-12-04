import { Data, Field } from "@clairejs/core";

//-- A Slack thread an agent reports in: a task a colleague gave it in Slack (its progress and hand-in go back there). The
//-- messages themselves never reach the platform: the machine's fleet-host watches Slack for its agents (chat/watch.ts).
@Data()
export class SlackThreadRef {
    @Field({ isRequired: true, textLength: 32 })
    channel!: string;

    @Field({ isRequired: true, textLength: 32 })
    threadTs!: string;

    @Field({ description: "The agent's Slack connector it was asked on (it answers with that account)", textLength: 64 })
    connector?: string;
}
