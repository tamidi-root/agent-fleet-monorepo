import { AbstractModel, Column, Enum, FK, Index, Model } from "@clairejs/core";

import { Agent } from "./agent";
import { Tenant } from "./tenant";

export enum BrowserSessionStatus {
    OPEN = "OPEN", //-- the agent is waiting for the owner
    LIVE = "LIVE", //-- both are on the channel
    ENDED = "ENDED",
}

//-- An agent's browser handed over to the owner (browser-session.ts): who may join, which sockets are on it, until when.
//-- The platform relays between the two sockets; it never has the key, so never the page or the input.
@Model()
@Index([["agentId", 1], ["status", 1]])
@Index([["tenantId", 1], ["createdAt", -1]])
export class BrowserSession extends AbstractModel {
    @Column({ isRequired: true, ...FK({ model: Tenant }) })
    tenantId!: string;

    @Column({ isRequired: true, ...FK({ model: Agent }) })
    agentId!: string;

    @Column({ isRequired: true, ...Enum(BrowserSessionStatus) })
    status!: BrowserSessionStatus;

    @Column({ isRequired: true, isTimestamp: true })
    expiresAt!: number;

    @Column({ textLength: 128 })
    agentSocketId?: string;

    @Column({ textLength: 128 })
    ownerSocketId?: string;

    @Column({ description: "The person who took over" })
    ownerUserId?: string;

    @Column({ isTimestamp: true })
    endedAt?: number;

    @Column({ description: "Who ended it: agent, owner, expired", textLength: 16 })
    endedBy?: string;
}
