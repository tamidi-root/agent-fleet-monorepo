import { Data, DataType, ElementDto, Enum, Field } from "@clairejs/core";

import { Envelope } from "../crypto/envelope";
import { AiProviderType } from "../models/ai-provider";
import { AgentKeyStatus } from "../models/agent-key";
import { KnowledgeKind } from "../models/project";
import { ChannelProvider } from "../project-channel";

@Data()
export class AgentKeyInfo {
    @Field({ isRequired: true })
    id!: string;

    @Field({ isRequired: true })
    agentId!: string;

    @Field({ isRequired: true })
    agentName!: string;

    @Field({ isRequired: true })
    computerId!: string;

    @Field({ isRequired: true })
    computerName!: string;

    @Field({ isRequired: true, textLength: 64 })
    keyId!: string;

    @Field({ isRequired: true, textLength: 64 })
    encryptionPublicKey!: string;

    @Field({ isRequired: true, textLength: 64 })
    signingPublicKey!: string;

    @Field({ isRequired: true, ...Enum(AgentKeyStatus) })
    status!: AgentKeyStatus;

    @Field({ textLength: 128 })
    endorsement?: string;

    @Field({ isRequired: true, isTimestamp: true })
    createdAt!: number;
}

@Data()
export class AgentKeyListResponse {
    @Field({ description: "Keys waiting for endorsement and keys in use", isRequired: true, ...ElementDto(AgentKeyInfo), vectorProps: { elementDataType: DataType.OBJECT } })
    keys!: AgentKeyInfo[];
}

//-- A computer's encryption key as the owner's browser sees it (design/encryption-plan.md §10)
@Data()
export class ComputerKeyInfo {
    @Field({ isRequired: true })
    computerId!: string;

    @Field({ isRequired: true })
    name!: string;

    @Field({ description: "The agent it runs, if any" })
    agentId?: string;

    @Field({ description: "X25519 public key (raw, base64url); unset for a computer registered before keys" })
    encryptionPublicKey?: string;

    @Field({ description: "HMAC of it with the registration secret" })
    encryptionKeyProof?: string;

    @Field({ description: "The tenant key's signature, once a browser pinned it" })
    encryptionKeyEndorsement?: string;

    @Field({ description: "The registration secret, sealed for the tenant key (until the key is pinned)", ...ElementDto(Envelope) })
    keySecret?: Envelope;
}

@Data()
export class ComputerKeyListResponse {
    @Field({ isRequired: true, ...ElementDto(ComputerKeyInfo), vectorProps: { elementDataType: DataType.OBJECT } })
    computers!: ComputerKeyInfo[];
}

@Data()
export class ComputerKeySecretBody {
    @Field({ description: "The registration secret, sealed for the tenant key (context contentContext.computerSecret)", isRequired: true, ...ElementDto(Envelope) })
    secret!: Envelope;
}

@Data()
export class PinComputerKeyBody {
    @Field({ description: "The tenant key's signature over the computer key claim", isRequired: true, textLength: 128 })
    endorsement!: string;
}

//-- an agent key made by the owner's browser for the agent's computer
@Data()
export class CreateAgentKeyBody {
    @Field({ isRequired: true })
    agentId!: string;

    @Field({ isRequired: true })
    computerId!: string;

    @Field({ description: "X25519 public key (raw, base64url)", isRequired: true, textLength: 64 })
    encryptionPublicKey!: string;

    @Field({ description: "Ed25519 public key (raw, base64url)", isRequired: true, textLength: 64 })
    signingPublicKey!: string;

    @Field({ isRequired: true, textLength: 128 })
    endorsement!: string;

    @Field({ description: "The private halves sealed to the computer's key", isRequired: true, ...ElementDto(Envelope) })
    sealedPrivate!: Envelope;
}

//-- What an envelope protects, so the browser can rebuild its context and add readers (key sync).
export enum KeySyncKind {
    PROJECT_GOAL = "PROJECT_GOAL",
    KNOWLEDGE = "KNOWLEDGE",
    AI_PROVIDER = "AI_PROVIDER",
    CONNECTOR = "CONNECTOR", //-- a connector's details
    CONNECTOR_SECRET = "CONNECTOR_SECRET", //-- a connector's shared access token, for the secretary and the agents allowed
    PROJECT_CONNECTOR = "PROJECT_CONNECTOR", //-- a project's settings for a connector
    SKILL = "SKILL", //-- a version of a company's own skill, for the agents that have it
    AGENT_CHANNEL = "AGENT_CHANNEL", //-- an agent's own chat app's credentials, for that agent
    AGENT_CHANNEL_ACCESS = "AGENT_CHANNEL_ACCESS", //-- who may write to an agent's own chat app, for that agent
    MEMORY_LAYER = "MEMORY_LAYER", //-- a shared memory layer's key: the company's (no projectId) or a project's, for its readers
    CONNECTOR_CLIENT = "CONNECTOR_CLIENT", //-- a connector's sign-in client, for the secretary
    CONNECTOR_REFRESH = "CONNECTOR_REFRESH", //-- a connector's refresh token, for the secretary
    GIT_KEY = "GIT_KEY", //-- an agent's SSH private key (id: the AgentGitKey), for that agent
    PROJECT_ENVIRONMENT = "PROJECT_ENVIRONMENT", //-- a project environment's URL (id: the project, environmentName), for the project's readers
}

@Data()
export class KeySyncItem {
    @Field({ isRequired: true, ...Enum(KeySyncKind) })
    kind!: KeySyncKind;

    @Field({ description: "The record: project, knowledge item, channel or AI provider", isRequired: true })
    id!: string;

    @Field({})
    projectId?: string;

    @Field({ ...Enum(KnowledgeKind) })
    knowledgeKind?: KnowledgeKind;

    @Field({ ...Enum(ChannelProvider) })
    channelType?: ChannelProvider;

    @Field({ ...Enum(AiProviderType) })
    providerType?: AiProviderType;

    @Field({ description: "AGENT_CHANNEL, AGENT_CHANNEL_ACCESS: the agent and its channel's ref" })
    agentId?: string;

    @Field({})
    agentChannelRef?: string;

    @Field({ description: "GIT_KEY: the key's ref (with agentId)" })
    gitKeyRef?: string;

    @Field({ description: "PROJECT_ENVIRONMENT: the environment's name (with projectId)" })
    environmentName?: string;

    @Field({ description: "The connector's ref (CONNECTOR, CONNECTOR_SECRET, CONNECTOR_CLIENT, CONNECTOR_REFRESH, PROJECT_CONNECTOR)" })
    connectorRef?: string;

    @Field({ description: "SKILL: the company skill and its version" })
    skillId?: string;

    @Field({})
    skillVersion?: number;

    @Field({ description: "PROJECT_CONNECTOR settings moved from a project channel (sealed under the channel's context, with channelType)" })
    legacyChannel?: boolean;

    @Field({ isRequired: true, ...ElementDto(Envelope) })
    envelope!: Envelope;

    @Field({ description: "Key ids that should be able to read it and can't yet", isRequired: true, vectorProps: { elementDataType: DataType.STRING } })
    missing!: string[];
}

//-- an agent on a new computer: its memory in storage is sealed for the key it had before
@Data()
export class MemoryHandOver {
    @Field({ isRequired: true })
    agentId!: string;

    @Field({ description: "The agent's current key", isRequired: true })
    keyId!: string;
}

@Data()
export class KeySyncResponse {
    @Field({ isRequired: true, ...ElementDto(KeySyncItem), vectorProps: { elementDataType: DataType.OBJECT } })
    items!: KeySyncItem[];

    @Field({ description: "Agents whose memory isn't readable by their current key yet: the browser re-seals it", ...ElementDto(MemoryHandOver), vectorProps: { elementDataType: DataType.OBJECT } })
    memory?: MemoryHandOver[];

    @Field({ description: "The active agent keys the items refer to", isRequired: true, ...ElementDto(AgentKeyInfo), vectorProps: { elementDataType: DataType.OBJECT } })
    keys!: AgentKeyInfo[];
}

@Data()
export class KeySyncUpdate {
    @Field({ isRequired: true, ...Enum(KeySyncKind) })
    kind!: KeySyncKind;

    @Field({ isRequired: true })
    id!: string;

    @Field({ description: "PROJECT_ENVIRONMENT: which of the project's environments" })
    environmentName?: string;

    @Field({ description: "The same envelope with more wraps", isRequired: true, ...ElementDto(Envelope) })
    envelope!: Envelope;
}

@Data()
export class KeySyncBody {
    @Field({ isRequired: true, ...ElementDto(KeySyncUpdate), vectorProps: { elementDataType: DataType.OBJECT, maxLength: 500 } })
    items!: KeySyncUpdate[];
}

@Data()
export class KeySyncResult {
    @Field({ isRequired: true })
    updated!: number;
}
