import { Data, Field } from "@clairejs/core";

//-- An email thread an agent reports in: a task someone gave it by email (its progress and hand-in go back there). The
//-- mail itself never reaches the platform: the machine's fleet-host reads the agent's mailbox.
@Data()
export class EmailThreadRef {
    @Field({ description: "The Message-ID of the mail the work was asked in: the agent replies to it", isRequired: true, textLength: 998 })
    messageId!: string;

    @Field({ description: "The agent's mail connector it was asked on (it answers with that account)", textLength: 64 })
    connector?: string;
}
