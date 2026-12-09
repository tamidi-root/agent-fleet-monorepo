import { AbstractHttpClient, stringifyQueries } from "@clairejs/client";
import { Register } from "@clairejs/core";

import { AddAgentMailboxBody, AgentMailboxListResponse, MailDiscoverResponse } from "../dtos/agent-mailbox";

//-- The inboxes an agent may read (its Communication tab), and the IMAP server guessed for a mail domain.
@Register()
export class AgentMailboxApi {
    constructor(private readonly http: AbstractHttpClient) {}

    async listMailboxes(agentId: string) {
        return await this.http.get<AgentMailboxListResponse>(`/agent/${agentId}/mailboxes`, {}, { noCache: true });
    }

    async addMailbox(agentId: string, body: AddAgentMailboxBody) {
        return await this.http.post<AgentMailboxListResponse>(`/agent/${agentId}/mailboxes`, body);
    }

    async removeMailbox(agentId: string, mailboxId: string) {
        return await this.http.delete<AgentMailboxListResponse>(`/agent/${agentId}/mailboxes/${mailboxId}`);
    }

    async discover(domain: string) {
        return await this.http.get<MailDiscoverResponse>(
            `/mail/discover?${stringifyQueries({ domain })}`,
            {},
            { noCache: true },
        );
    }
}
