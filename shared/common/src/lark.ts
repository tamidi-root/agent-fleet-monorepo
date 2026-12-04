import { Data, Field } from "@clairejs/core";

//-- A Lark thread an agent reports in: a task a colleague gave it in Lark (its progress and hand-in go back there). The
//-- messages themselves never reach the platform: the machine's fleet-host watches Lark for its agents (chat/watch.ts).
@Data()
export class LarkThreadRef {
    @Field({ isRequired: true, textLength: 64 })
    chatId!: string;

    @Field({ description: "The message the work was asked in (om_…): the agent replies to it", isRequired: true, textLength: 64 })
    rootId!: string;

    @Field({ description: "The agent's Lark connector it was asked on (it answers with that account)", textLength: 64 })
    connector?: string;
}
