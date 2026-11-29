import { Data, DataType, ElementDto, Enum, Field } from "@clairejs/core";

import { AiProviderStatus, AiProviderType } from "../models/ai-provider";
import { ComputerStatus } from "../models/computer";
import { Role } from "../roles";

//-- Email: the agents' mailboxes, read-only

@Data()
export class SettingsMailbox {
    @Field({ isRequired: true })
    agentId!: string;

    @Field({ isRequired: true })
    email!: string;

    @Field({ isRequired: true })
    name!: string;

    @Field({ isRequired: true, ...Enum(Role) })
    role!: Role;

    @Field({ description: "The mailbox password is stored", isRequired: true })
    hasPassword!: boolean;
}

@Data()
export class SettingsEmail {
    @Field({ isRequired: true })
    domain!: string;

    @Field({ description: "Live MX lookup found records", isRequired: true })
    mxOk!: boolean;

    @Field({ isRequired: true, ...ElementDto(SettingsMailbox), vectorProps: { elementDataType: DataType.OBJECT } })
    mailboxes!: SettingsMailbox[];
}

//-- Computers

@Data()
export class SettingsComputer {
    @Field({ isRequired: true })
    id!: string;

    @Field({ isRequired: true })
    name!: string;

    @Field({ isRequired: true, ...Enum(ComputerStatus) })
    status!: ComputerStatus;

    @Field({})
    os?: string;

    @Field({})
    arch?: string;

    @Field({})
    cores?: number;

    @Field({})
    memoryGb?: number;

    @Field({})
    fleetHostVersion?: string;

    @Field({ description: "A container runtime was found at registration" })
    containerRuntime?: string;

    @Field({ description: "Agent whose laptop runs here; unset = free" })
    agentId?: string;

    @Field({})
    agentName?: string;

    @Field({ floating: true })
    cpuPct?: number;

    @Field({ floating: true })
    ramPct?: number;

    @Field({ floating: true })
    diskUsedGb?: number;

    @Field({})
    diskTotalGb?: number;

    @Field({ isTimestamp: true })
    lastSeenAt?: number;

    @Field({ description: "INVITED: when the registration token expires", isTimestamp: true })
    tokenExpiresAt?: number;

    @Field({ isTimestamp: true })
    removedAt?: number;

    @Field({ isRequired: true, isTimestamp: true })
    createdAt!: number;
}

@Data()
export class SettingsComputers {
    @Field({ isRequired: true, ...ElementDto(SettingsComputer), vectorProps: { elementDataType: DataType.OBJECT } })
    computers!: SettingsComputer[];
}

@Data()
export class ComputerList {
    @Field({ isRequired: true, ...ElementDto(SettingsComputer), vectorProps: { elementDataType: DataType.OBJECT } })
    computers!: SettingsComputer[];
}

//-- Add computer: the name first, then the registration command with a single-use token

@Data()
export class AddComputerBody {
    @Field({ isRequired: true, textLength: 64 })
    name!: string;
}

@Data()
export class AddComputerResponse {
    @Field({ isRequired: true, ...ElementDto(SettingsComputer) })
    computer!: SettingsComputer;

    @Field({ description: "The registration token: shown once, works once", isRequired: true })
    token!: string;

    @Field({ isRequired: true, isTimestamp: true })
    expiresAt!: number;
}

//-- AI providers and budget limits

@Data()
export class SettingsAiProvider {
    @Field({ isRequired: true, ...Enum(AiProviderType) })
    type!: AiProviderType;

    @Field({ isRequired: true, ...Enum(AiProviderStatus) })
    status!: AiProviderStatus;

    @Field({})
    keyMask?: string;

    @Field({})
    baseUrl?: string;

    @Field({ isRequired: true, vectorProps: { elementDataType: DataType.STRING } })
    models!: string[];

    @Field({ isRequired: true, isTimestamp: true })
    createdAt!: number;
}

@Data()
export class SettingsAi {
    @Field({ isRequired: true, ...ElementDto(SettingsAiProvider), vectorProps: { elementDataType: DataType.OBJECT } })
    providers!: SettingsAiProvider[];

    @Field({ isRequired: true })
    capCents!: number;

    @Field({ isRequired: true })
    agentBudgetCents!: number;

    @Field({ isRequired: true })
    warnAtPct!: number;

    @Field({ description: "Sum of the agents' spend this month", isRequired: true })
    spentCents!: number;
}

@Data()
export class AiProviderParams {
    @Field({ isRequired: true, ...Enum(AiProviderType) })
    type!: AiProviderType;
}

@Data()
export class SaveAiProviderBody {
    @Field({ description: "A new key; only a mask is kept", textLength: 512 })
    key?: string;

    @Field({ description: "Proxy URL (LiteLLM)", textLength: 512 })
    baseUrl?: string;

    @Field({ vectorProps: { elementDataType: DataType.STRING } })
    models?: string[];
}

@Data()
export class SaveBudgetBody {
    @Field({ isRequired: true })
    capCents!: number;

    @Field({ isRequired: true })
    agentBudgetCents!: number;

    @Field({ isRequired: true })
    warnAtPct!: number;
}

//-- Memory storage

export enum MemoryProvider {
    AWS = "AWS",
    GCP = "GCP",
    AZURE = "AZURE",
    S3_COMPATIBLE = "S3_COMPATIBLE",
}

@Data()
export class SettingsMemory {
    @Field({ ...Enum(MemoryProvider) })
    provider?: MemoryProvider;

    @Field({ description: "Bucket or container" })
    bucket?: string;

    @Field({ description: "Region, location, storage account or endpoint" })
    location?: string;

    @Field({ description: "Role, service account, client or access key" })
    principal?: string;

    @Field({ description: "KMS key, project id or directory id" })
    extra?: string;
}

@Data()
export class SaveMemoryBody {
    @Field({ isRequired: true, ...Enum(MemoryProvider) })
    provider!: MemoryProvider;

    @Field({ isRequired: true, textLength: 256 })
    bucket!: string;

    @Field({ textLength: 512 })
    location?: string;

    @Field({ textLength: 512 })
    principal?: string;

    @Field({ textLength: 512 })
    extra?: string;

    @Field({ description: "S3-compatible secret key; not stored yet", textLength: 512 })
    secretKey?: string;
}

@Data()
export class CompanySettings {
    @Field({ isRequired: true, ...ElementDto(SettingsEmail) })
    email!: SettingsEmail;

    @Field({ isRequired: true, ...ElementDto(SettingsComputers) })
    computers!: SettingsComputers;

    @Field({ isRequired: true, ...ElementDto(SettingsAi) })
    ai!: SettingsAi;

    @Field({ isRequired: true, ...ElementDto(SettingsMemory) })
    memory!: SettingsMemory;
}
