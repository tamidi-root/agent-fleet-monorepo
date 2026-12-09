import { Data, DataType, ElementDto, Enum, Field } from "@clairejs/core";

import { ConnectionStatus } from "../connector";
import { MailGuessSource, MailProvider, MailSecurity } from "../mail";

//-- The inboxes an agent may read, on its Communication tab (docs/agent-mail-plan.md): IMAP connectors given to it.

@Data()
export class AgentMailboxInfo {
    @Field({ isRequired: true })
    id!: string;

    @Field({ isRequired: true })
    connectorId!: string;

    @Field({ description: "The connector's name", isRequired: true })
    name!: string;

    @Field({
        description: "How the agent's login went, as its computer reported it; unset: not tested yet",
        ...Enum(ConnectionStatus),
    })
    status?: ConnectionStatus;

    @Field({ description: "Why it failed (a category, never content)" })
    error?: string;

    @Field({ isTimestamp: true })
    connectedAt?: number;
}

@Data()
export class AgentMailboxListResponse {
    @Field({ isRequired: true, ...ElementDto(AgentMailboxInfo), vectorProps: { elementDataType: DataType.OBJECT } })
    mailboxes!: AgentMailboxInfo[];
}

@Data()
export class AddAgentMailboxBody {
    @Field({ description: "An IMAP connector of the company", isRequired: true })
    connectorId!: string;
}

@Data()
export class AgentMailboxParam {
    @Field({ isRequired: true })
    id!: string;

    @Field({ isRequired: true })
    mailboxId!: string;
}

@Data()
export class MailDiscoverQuery {
    @Field({ description: "A mail domain, or an address on it", isRequired: true, textLength: 320 })
    domain!: string;
}

//-- the IMAP server guessed for a mail domain: the console prefills the settings with it
@Data()
export class MailDiscoverResponse {
    @Field({ isRequired: true })
    domain!: string;

    @Field({ isRequired: true })
    host!: string;

    @Field({ isRequired: true })
    port!: number;

    @Field({ isRequired: true, ...Enum(MailSecurity) })
    security!: MailSecurity;

    @Field({ isRequired: true, ...Enum(MailGuessSource) })
    source!: MailGuessSource;

    @Field({ ...Enum(MailProvider) })
    provider?: MailProvider;
}
