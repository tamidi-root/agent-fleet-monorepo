import { AbstractModel, Column, Enum, FK, Index, Model } from "@clairejs/core";

import { Agent } from "./agent";
import { Computer } from "./computer";
import { Tenant } from "./tenant";

export enum AgentKeyStatus {
    PENDING = "PENDING", //-- made by fleet-host, waiting for the owner's browser to endorse it
    ACTIVE = "ACTIVE", //-- endorsed by the tenant key: writers may wrap data keys to it
    REVOKED = "REVOKED", //-- the agent left the computer (take back, deletion) or the computer made a new key
}

//-- The key directory (design/encryption-plan.md §2): one key pair per agent per computer, made by fleet-host, which
//-- keeps the private halves. The platform holds the public halves and the tenant key's endorsement, which every
//-- writer checks against the tenant key it trusts before wrapping a data key to it.
@Model()
@Index([["tenantId", 1], ["status", 1]])
@Index([["agentId", 1]])
@Index([["keyId", 1]], { unique: true })
export class AgentKey extends AbstractModel {
    @Column({ isRequired: true, ...FK({ model: Tenant }) })
    tenantId!: string;

    @Column({ isRequired: true, ...FK({ model: Agent }) })
    agentId!: string;

    @Column({ isRequired: true, ...FK({ model: Computer }) })
    computerId!: string;

    @Column({ description: "Key id in envelopes (agentKeyId of the public halves)", isRequired: true, textLength: 64 })
    keyId!: string;

    @Column({ description: "X25519 public key (raw, base64url)", isRequired: true, textLength: 64 })
    encryptionPublicKey!: string;

    @Column({ description: "Ed25519 public key (raw, base64url)", isRequired: true, textLength: 64 })
    signingPublicKey!: string;

    @Column({ isRequired: true, ...Enum(AgentKeyStatus) })
    status!: AgentKeyStatus;

    @Column({ description: "The tenant key's signature over the key claim (base64url)", textLength: 128 })
    endorsement?: string;

    @Column({ isTimestamp: true })
    endorsedAt?: number;

    @Column({ isTimestamp: true })
    revokedAt?: number;
}
