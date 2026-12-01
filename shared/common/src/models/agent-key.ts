import { AbstractModel, Column, DataType, Enum, FK, Index, Model } from "@clairejs/core";

import type { Envelope } from "../crypto/envelope";

import { Agent } from "./agent";
import { Computer } from "./computer";
import { Tenant } from "./tenant";

export enum AgentKeyStatus {
    PENDING = "PENDING", //-- (older keys) made by fleet-host, waiting for an endorsement that no longer comes
    ACTIVE = "ACTIVE", //-- endorsed by the tenant key: writers may wrap data keys to it
    REVOKED = "REVOKED", //-- the agent left the computer (take back, deletion) or the computer made a new key
}

//-- The key directory (design/encryption-plan.md §2, §10): one key pair per agent per computer, made by the owner's
//-- browser at Give computer and endorsed by it at once; its private halves are sealed to the computer's key (which the
//-- browser pinned with the registration secret), so only fleet-host on that computer opens them. The platform holds
//-- the public halves, the endorsement and the sealed private halves, and can open none of it.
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

    @Column({ description: "The private halves, sealed to the computer's key by the owner's browser", dataType: DataType.OBJECT })
    sealedPrivate?: Envelope;
}
