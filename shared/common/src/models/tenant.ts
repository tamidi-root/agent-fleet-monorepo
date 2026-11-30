import { AbstractModel, Column, Index, Model } from "@clairejs/core";

//-- A company (tenant). Its agents, computers, memory and model keys are tenant property: platform
//-- admin endpoints only read the account fields and counts (design notes §14a).
@Model()
@Index([["emailDomain", 1]], { unique: true })
export class Tenant extends AbstractModel {
    @Column({ description: "Company name", isRequired: true, textLength: 128 })
    name!: string;

    @Column({ description: "Domain the agents' mailboxes live on; cannot change", isRequired: true, textLength: 253 })
    emailDomain!: string;

    @Column({ description: "User id of the owner", isRequired: true })
    ownerId!: string;

    @Column({ description: "When the owner accepted the terms", isTimestamp: true })
    termsAcceptedAt?: number;

    @Column({ description: "Whether the platform has suspended this tenant" })
    suspended?: boolean;

    //-- spend limits, cents
    @Column({ description: "Company spend cap per month" })
    capCents?: number;

    @Column({ description: "Default monthly budget for a new agent" })
    agentBudgetCents?: number;

    @Column({ description: "Warn the owner at this share of the cap, percent" })
    warnAtPct?: number;

    //-- where agents keep their memory (design/memory-settings-plan.md)
    @Column({ description: "Memory storage provider: PLATFORM, AWS (GCP, AZURE, S3_COMPATIBLE later)" })
    memoryProvider?: string;

    @Column({ description: "Bucket or container" })
    memoryBucket?: string;

    @Column({ description: "Region, location or endpoint" })
    memoryLocation?: string;

    @Column({ description: "Role, service account or client used to reach the storage" })
    memoryPrincipal?: string;

    @Column({ description: "KMS key (AWS), project id (GCP) or directory id (Azure)" })
    memoryExtra?: string;

    @Column({ description: "ExternalId the tenant's role trust policy requires (AWS)", textLength: 64 })
    memoryExternalId?: string;

    @Column({ description: "Hash of the one-time token in the AWS quick-create link", textLength: 64 })
    memoryConnectTokenHash?: string;

    @Column({ description: "When the quick-create token expires", isTimestamp: true })
    memoryConnectExpiresAt?: number;

    @Column({ description: "Hash of the secret the connecting AWS stack holds; its Delete event must present it", textLength: 64 })
    memoryConnectionHash?: string;

    @Column({ description: "AWS stack that connected the storage", textLength: 512 })
    memoryStackId?: string;

    @Column({ description: "When the storage last passed the access test", isTimestamp: true })
    memoryVerifiedAt?: number;

    @Column({ description: "When the AWS stack that connected the storage was deleted", isTimestamp: true })
    memoryDisconnectedAt?: number;

    @Column({ description: "Embedding source: LOCAL or PROVIDER" })
    memoryEmbedSource?: string;

    @Column({ description: "AI provider used for embeddings (PROVIDER)" })
    memoryEmbedProvider?: string;

    @Column({ description: "Embedding model id", textLength: 128 })
    memoryEmbedModel?: string;

    @Column({ description: "Embedding dimension" })
    memoryEmbedDim?: number;

    @Column({ description: "Bytes in platform storage at the last measurement" })
    memoryUsageBytes?: number;

    @Column({ description: "When platform storage was last measured", isTimestamp: true })
    memoryUsageAt?: number;

    //-- per-tenant overrides of the platform limits; unset = platform default
    @Column({ description: "Max agents override" })
    maxAgents?: number;

    @Column({ description: "Max computers override" })
    maxComputers?: number;

    @Column({ description: "Requests per minute per agent override" })
    requestsPerMinPerAgent?: number;
}
