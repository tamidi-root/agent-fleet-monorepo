import { AbstractModel, Column, Index, Model } from "@clairejs/core";

//-- A company (tenant). Its agents, computers, memory and model keys are tenant property: platform
//-- admin endpoints only read the account fields and counts (design notes §14a).
@Model()
@Index([["slug", 1]], { unique: true })
@Index([["emailDomain", 1]], { unique: true })
export class Tenant extends AbstractModel {
    @Column({ description: "Company id, derived from the name at creation; never changes", isRequired: true, textLength: 64 })
    slug!: string;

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

    //-- computers register with fleet-host using this token; only a hash and the last 4 are kept
    @Column({ description: "Hash of the computer registration token" })
    registrationTokenHash?: string;

    @Column({ description: "Last 4 characters of the registration token" })
    registrationTokenLast4?: string;

    //-- where agents keep identity and memory (design notes §7)
    @Column({ description: "Memory storage provider: AWS, GCP, AZURE, S3_COMPATIBLE" })
    memoryProvider?: string;

    @Column({ description: "Bucket or container" })
    memoryBucket?: string;

    @Column({ description: "Region, location or endpoint" })
    memoryLocation?: string;

    @Column({ description: "Role, service account or client used to reach the storage" })
    memoryPrincipal?: string;

    @Column({ description: "KMS key (AWS), project id (GCP) or directory id (Azure)" })
    memoryExtra?: string;

    //-- per-tenant overrides of the platform limits; unset = platform default
    @Column({ description: "Max agents override" })
    maxAgents?: number;

    @Column({ description: "Max computers override" })
    maxComputers?: number;

    @Column({ description: "Requests per minute per agent override" })
    requestsPerMinPerAgent?: number;
}
