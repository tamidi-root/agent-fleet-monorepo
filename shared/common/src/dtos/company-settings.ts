import { Data, DataType, ElementDto, Enum, Field } from "@clairejs/core";

import { AiProviderStatus, AiProviderType } from "../models/ai-provider";
import { ComputerStatus } from "../models/computer";
import { MemoryCheckId, MemoryEmbedSource, MemoryMoveStatus, MemoryProvider, MemoryStatus } from "../memory";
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

//-- Memory: storage, embeddings, per-agent memory (design/memory-settings-plan.md)

@Data()
export class SettingsMemoryEmbedding {
    @Field({ isRequired: true, ...Enum(MemoryEmbedSource) })
    source!: MemoryEmbedSource;

    @Field({ description: "PROVIDER: the AI provider", ...Enum(AiProviderType) })
    provider?: AiProviderType;

    @Field({ isRequired: true })
    model!: string;

    @Field({ isRequired: true })
    dim!: number;
}

@Data()
export class SettingsMemoryUsage {
    @Field({ description: "Bytes at the last measurement", isRequired: true })
    bytes!: number;

    @Field({ isTimestamp: true })
    measuredAt?: number;

    @Field({ description: "Charge so far this month, cents", isRequired: true })
    monthCents!: number;
}

@Data()
export class SettingsMemoryAgent {
    @Field({ isRequired: true })
    agentId!: string;

    @Field({ isRequired: true })
    name!: string;

    @Field({ isRequired: true, ...Enum(Role) })
    role!: Role;

    @Field({})
    version?: number;

    @Field({})
    nodes?: number;

    @Field({})
    bytes?: number;

    @Field({ isTimestamp: true })
    syncedAt?: number;
}

@Data()
export class SettingsMemoryMove {
    @Field({ isRequired: true })
    id!: string;

    @Field({ isRequired: true, ...Enum(MemoryMoveStatus) })
    status!: MemoryMoveStatus;

    @Field({ isRequired: true, ...Enum(MemoryProvider) })
    fromProvider!: MemoryProvider;

    @Field({ isRequired: true, ...Enum(MemoryProvider) })
    toProvider!: MemoryProvider;

    @Field({})
    toBucket?: string;

    @Field({ isRequired: true })
    deleteSource!: boolean;

    @Field({ description: "Agent folders done", isRequired: true })
    agentsDone!: number;

    @Field({ isRequired: true })
    agentsTotal!: number;

    @Field({ isRequired: true })
    copiedObjects!: number;

    @Field({ isRequired: true })
    copiedBytes!: number;

    @Field({})
    error?: string;

    @Field({ isRequired: true, isTimestamp: true })
    startedAt!: number;

    @Field({ isTimestamp: true })
    finishedAt?: number;
}

@Data()
export class SettingsMemory {
    @Field({ ...Enum(MemoryProvider) })
    provider?: MemoryProvider;

    @Field({ isRequired: true, ...Enum(MemoryStatus) })
    status!: MemoryStatus;

    @Field({ description: "Bucket or container (your storage)" })
    bucket?: string;

    @Field({ description: "Region, location, storage account or endpoint" })
    location?: string;

    @Field({ description: "Role, service account, client or access key" })
    principal?: string;

    @Field({ description: "KMS key, project id or directory id" })
    extra?: string;

    @Field({ isTimestamp: true })
    verifiedAt?: number;

    @Field({ isTimestamp: true })
    disconnectedAt?: number;

    @Field({ description: "Connecting AWS through a quick-create link is available", isRequired: true })
    connectAvailable!: boolean;

    @Field({ description: "Platform storage region", isRequired: true })
    platformRegion!: string;

    @Field({ description: "Platform storage", ...ElementDto(SettingsMemoryUsage) })
    usage?: SettingsMemoryUsage;

    @Field({ isRequired: true, ...ElementDto(SettingsMemoryEmbedding) })
    embedding!: SettingsMemoryEmbedding;

    @Field({ isRequired: true, ...ElementDto(SettingsMemoryAgent), vectorProps: { elementDataType: DataType.OBJECT } })
    agents!: SettingsMemoryAgent[];

    @Field({ description: "The open storage switch, or the last one that finished", ...ElementDto(SettingsMemoryMove) })
    move?: SettingsMemoryMove;
}

@Data()
export class SaveMemoryBody {
    @Field({ description: "PLATFORM; the tenant's AWS storage is connected through the quick-create link", isRequired: true, ...Enum(MemoryProvider) })
    provider!: MemoryProvider;
}

@Data()
export class StartMoveBody {
    @Field({ description: "PLATFORM; switching to the tenant's AWS storage goes through the quick-create link", isRequired: true, ...Enum(MemoryProvider) })
    provider!: MemoryProvider;
}

@Data()
export class MemoryCheck {
    @Field({ isRequired: true, ...Enum(MemoryCheckId) })
    id!: MemoryCheckId;

    @Field({ isRequired: true })
    ok!: boolean;

    @Field({ description: "Why it failed" })
    detail?: string;
}

@Data()
export class MemoryTestResponse {
    @Field({ isRequired: true })
    ok!: boolean;

    @Field({ description: "Nothing was checked: this environment has no platform bucket", isRequired: true })
    skipped!: boolean;

    @Field({ isRequired: true, ...ElementDto(MemoryCheck), vectorProps: { elementDataType: DataType.OBJECT } })
    checks!: MemoryCheck[];
}

@Data()
export class ConnectAwsBody {
    @Field({ description: "Switch the active storage to this one when the stack reports" })
    move?: boolean;

    @Field({ description: "Switching: delete the platform storage copy when done" })
    deleteSource?: boolean;
}

@Data()
export class ConnectAwsResponse {
    @Field({ description: "AWS console quick-create link", isRequired: true })
    url!: string;

    @Field({ isRequired: true, isTimestamp: true })
    expiresAt!: number;
}

@Data()
export class SaveEmbeddingBody {
    @Field({ isRequired: true, ...Enum(MemoryEmbedSource) })
    source!: MemoryEmbedSource;

    @Field({ ...Enum(AiProviderType) })
    provider?: AiProviderType;

    @Field({ textLength: 128 })
    model?: string;

    @Field({ description: "LiteLLM: the model's dimension" })
    dim?: number;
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
