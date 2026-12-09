import { AbstractModel, Column, FK, Index, Model } from "@clairejs/core";

import { Agent } from "./agent";
import { Connector } from "./connector";
import { Tenant } from "./tenant";

//-- An IMAP connector given to an agent on its Communication tab (docs/agent-mail-plan.md): the agent may read that
//-- inbox, read-only. The connector's details are sealed for the agents it is given to (key sync); how the agent's
//-- login went is its AgentConnection.
@Model()
@Index([["tenantId", 1]])
@Index([["connectorId", 1]])
@Index(
    [
        ["agentId", 1],
        ["connectorId", 1],
    ],
    { unique: true },
)
export class AgentMailbox extends AbstractModel {
    @Column({ isRequired: true, ...FK({ model: Tenant }) })
    tenantId!: string;

    @Column({ isRequired: true, ...FK({ model: Agent }) })
    agentId!: string;

    @Column({ isRequired: true, ...FK({ model: Connector }) })
    connectorId!: string;
}
