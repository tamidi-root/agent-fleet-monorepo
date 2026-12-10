import { Register } from "@clairejs/core";
import { AbstractDbAdapter, type ITransaction } from "@clairejs/orm";
import { AbstractService } from "@clairejs/server";

import {
    type Agent,
    AgentConnection,
    AgentMailbox,
    type AgentMailboxInfo,
    AgentStatus,
    Connector,
    ConnectorStatus,
    MAX_AGENT_MAILBOXES,
} from "common";

import { Errors } from "../utils/errors";
import { isGivenConnector } from "./connector-service";

//-- The inboxes an agent may read (docs/agent-mail-plan.md §3): the company's IMAP connectors, given to it one by one on
//-- its Communication tab. Giving one is what lets key sync seal the inbox's settings for this agent; how its login
//-- went is its AgentConnection, reported by its computer.
@Register()
export class AgentMailboxService extends AbstractService {
    constructor(protected readonly db: AbstractDbAdapter) {
        super(db);
    }

    async list(agentId: string, tx?: ITransaction): Promise<AgentMailboxInfo[]> {
        const mailboxes = await this.db.use(AgentMailbox, tx).getRecords({ _eq: { agentId } });
        if (!mailboxes.length) return [];
        const [connectors, connections] = await Promise.all([
            this.db.use(Connector, tx).getByIds([...new Set(mailboxes.map((item) => item.connectorId))]),
            this.db.use(AgentConnection, tx).getRecords({ _eq: { agentId } }),
        ]);
        return mailboxes
            .sort((left, right) => left.createdAt - right.createdAt)
            .flatMap((mailbox) => {
                const connector = connectors.find(
                    (item) => item.id === mailbox.connectorId && item.status !== ConnectorStatus.REMOVED,
                );
                if (!connector) return [];
                const connection = connections.find((item) => item.connectorId === connector.id);
                return [
                    {
                        id: mailbox.id,
                        connectorId: connector.id,
                        name: connector.name,
                        kind: connector.kind,
                        ...(connection && { status: connection.status }),
                        ...(connection?.error && { error: connection.error }),
                        ...(connection?.connectedAt && { connectedAt: connection.connectedAt }),
                    },
                ];
            });
    }

    async add(agent: Pick<Agent, "id" | "tenantId" | "status">, connectorId: string, tx: ITransaction) {
        if (agent.status === AgentStatus.DELETED) throw Errors.NOT_FOUND("Agent not found");
        const connector = await this.db
            .use(Connector, tx)
            .getById(connectorId)
            .catch(() => undefined);
        if (!connector || connector.tenantId !== agent.tenantId || connector.status === ConnectorStatus.REMOVED)
            throw Errors.NOT_FOUND("Connector not found");
        if (!isGivenConnector(connector)) throw Errors.BAD_USER_INPUT("Only an inbox or a Google Chat is given to an agent here");
        const mine = await this.db
            .use(AgentMailbox, tx)
            .getRecords({ _eq: { agentId: agent.id } }, { projection: ["connectorId"] });
        if (mine.some((item) => item.connectorId === connector.id))
            throw Errors.BAD_USER_INPUT("The agent reads this one already");
        if (mine.length >= MAX_AGENT_MAILBOXES)
            throw Errors.BAD_USER_INPUT(`An agent reads at most ${MAX_AGENT_MAILBOXES} inboxes and chats`);
        await this.db
            .use(AgentMailbox, tx)
            .createOne({ tenantId: agent.tenantId, agentId: agent.id, connectorId: connector.id });
        //-- its login is tested again by this agent's computer
        await this.db.use(AgentConnection, tx).deleteMany({ _eq: { agentId: agent.id, connectorId: connector.id } });
        return connector;
    }

    async remove(agentId: string, mailboxId: string, tx: ITransaction) {
        const mailbox = await this.db
            .use(AgentMailbox, tx)
            .getById(mailboxId)
            .catch(() => undefined);
        if (!mailbox || mailbox.agentId !== agentId) throw Errors.NOT_FOUND("Not found");
        await this.db.use(AgentMailbox, tx).deleteById(mailbox.id);
        await this.db.use(AgentConnection, tx).deleteMany({ _eq: { agentId, connectorId: mailbox.connectorId } });
        return mailbox;
    }
}
