import { Data, DataType, ElementDto, Enum, Field } from "@clairejs/core";

import { MemoryMoveStatus, MemoryProvider, MemoryStatus } from "../memory";
import { AgentKeyInfo } from "./agent-key";
import { SettingsMemoryEmbedding } from "./company-settings";

//-- Agent → Memory tab: the agent's own memory setting, what it holds, and moving it to the company's default storage

@Data()
export class AgentMemoryStorage {
    @Field({ description: "Unset: no storage chosen", ...Enum(MemoryProvider) })
    provider?: MemoryProvider;

    @Field({})
    bucket?: string;

    @Field({ description: "Region" })
    location?: string;
}

@Data()
export class AgentMemoryMove {
    @Field({ isRequired: true })
    id!: string;

    @Field({ isRequired: true, ...Enum(MemoryMoveStatus) })
    status!: MemoryMoveStatus;

    @Field({ isRequired: true, ...ElementDto(AgentMemoryStorage) })
    from!: AgentMemoryStorage;

    @Field({ isRequired: true, ...ElementDto(AgentMemoryStorage) })
    to!: AgentMemoryStorage;

    @Field({ isRequired: true })
    deleteSource!: boolean;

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
export class AgentMemory {
    @Field({ description: "Its storage's status", isRequired: true, ...Enum(MemoryStatus) })
    status!: MemoryStatus;

    @Field({ isRequired: true, ...ElementDto(AgentMemoryStorage) })
    storage!: AgentMemoryStorage;

    @Field({ description: "The company's default storage, when the agent's memory is elsewhere and can move there", ...ElementDto(AgentMemoryStorage) })
    defaultStorage?: AgentMemoryStorage;

    @Field({ description: "Fixed when the agent was set up", isRequired: true, ...ElementDto(SettingsMemoryEmbedding) })
    embedding!: SettingsMemoryEmbedding;

    @Field({ description: "Entries in the latest snapshot" })
    nodes?: number;

    @Field({})
    bytes?: number;

    @Field({ isTimestamp: true })
    syncedAt?: number;

    @Field({ description: "The open move, or the last one", ...ElementDto(AgentMemoryMove) })
    move?: AgentMemoryMove;
}

@Data()
export class MoveMemoryBody {
    @Field({ description: "Delete the copy in platform storage once copied (platform storage only)", isRequired: true })
    deleteSource!: boolean;
}

//-- Agent-facing memory API (design/memory-settings-plan.md §4). Agents never hold storage credentials: they
//-- get presigned URLs for one object in their own folder.

@Data()
export class AgentSessionResponse {
    @Field({ description: "Agent session: works only for this agent", isRequired: true })
    token!: string;

    @Field({ isRequired: true, isTimestamp: true })
    expiresAt!: number;
}

@Data()
export class AgentMemoryConfig {
    @Field({ description: "The company has a working memory storage", isRequired: true })
    ready!: boolean;

    @Field({ isRequired: true, ...ElementDto(SettingsMemoryEmbedding) })
    embedding!: SettingsMemoryEmbedding;

    @Field({ description: "Its memory in storage opens with its current key (written with it, or handed over to it): an object that doesn't is damaged" })
    readable?: boolean;
}

@Data()
export class MemoryObjectBody {
    @Field({ description: "ops/<seq>.jsonl or snapshots/v<n>.json, relative to the agent's folder", isRequired: true, textLength: 64 })
    key!: string;
}

@Data()
export class MemoryUrlResponse {
    @Field({ isRequired: true })
    url!: string;

    @Field({ isRequired: true, isTimestamp: true })
    expiresAt!: number;
}

@Data()
export class MemoryListBody {
    @Field({ description: "ops/ or snapshots/", isRequired: true, textLength: 16 })
    prefix!: string;

    @Field({ description: "Only keys after this one (relative)", textLength: 64 })
    after?: string;
}

@Data()
export class MemoryListItem {
    @Field({ description: "Relative to the agent's folder", isRequired: true })
    key!: string;

    @Field({ isRequired: true })
    size!: number;
}

@Data()
export class MemoryListResponse {
    @Field({ isRequired: true, ...ElementDto(MemoryListItem), vectorProps: { elementDataType: DataType.OBJECT } })
    items!: MemoryListItem[];

    @Field({ description: "More keys follow: list again after the last one", isRequired: true })
    truncated!: boolean;
}

@Data()
export class MemoryManifest {
    @Field({ description: "Snapshot version", isRequired: true })
    version!: number;

    @Field({ description: "Key of the snapshot, e.g. snapshots/v12.json" })
    snapshot?: string;

    @Field({ description: "Ops with a higher sequence are replayed after the snapshot", isRequired: true })
    opsAfter!: number;

    @Field({ description: "Entries (nodes) in the snapshot", isRequired: true })
    nodes!: number;

    @Field({ description: "Bytes of the snapshot and the ops after it", isRequired: true })
    bytes!: number;

    @Field({ isRequired: true, textLength: 128 })
    embedModel!: string;

    @Field({ isRequired: true })
    embedDim!: number;
}

@Data()
export class PutManifestBody {
    @Field({ isRequired: true, ...ElementDto(MemoryManifest) })
    manifest!: MemoryManifest;

    @Field({ description: "ETag of the manifest it replaces; unset = there is none yet", textLength: 128 })
    ifMatch?: string;

    @Field({ description: "The writing agent's key, sent once it could open all of its memory (its restore is done)", textLength: 64 })
    keyId?: string;
}

//-- The owner's view of an agent's memory (the console's memory graph, and the hand-over to a new key): the objects that
//-- make up its latest state, each with a short-lived link. Their content is sealed: only the browser opens it.
@Data()
export class MemoryObjectLink {
    @Field({ description: "Relative to the agent's folder", isRequired: true })
    key!: string;

    @Field({ description: "Bytes, when listed" })
    size?: number;

    @Field({ isRequired: true })
    url!: string;
}

@Data()
export class AgentMemoryObjects {
    @Field({ description: "Unset: the agent hasn't written memory yet", ...ElementDto(MemoryManifest) })
    manifest?: MemoryManifest;

    @Field({ description: "The latest snapshot", ...ElementDto(MemoryObjectLink) })
    snapshot?: MemoryObjectLink;

    @Field({ description: "The op logs after the snapshot (all of them without one), oldest first", isRequired: true, ...ElementDto(MemoryObjectLink), vectorProps: { elementDataType: DataType.OBJECT } })
    ops!: MemoryObjectLink[];

    @Field({ description: "More op logs than listed", isRequired: true })
    truncated!: boolean;

    @Field({ description: "The agent's keys, past ones too: the writers its memory is checked against", isRequired: true, ...ElementDto(AgentKeyInfo), vectorProps: { elementDataType: DataType.OBJECT } })
    keys!: AgentKeyInfo[];
}

@Data()
export class MemoryUploadUrlsBody {
    @Field({ description: "ops/<seq>.jsonl or snapshots/v<n>.json keys", isRequired: true, vectorProps: { elementDataType: DataType.STRING } })
    keys!: string[];
}

@Data()
export class MemoryUploadUrlsResponse {
    @Field({ isRequired: true, ...ElementDto(MemoryObjectLink), vectorProps: { elementDataType: DataType.OBJECT } })
    items!: MemoryObjectLink[];
}

@Data()
export class MemoryHandedOverBody {
    @Field({ description: "The agent's current key, which can now read every object of its memory", isRequired: true, textLength: 64 })
    keyId!: string;
}

@Data()
export class ManifestResponse {
    @Field({ description: "Unset: no manifest yet", ...ElementDto(MemoryManifest) })
    manifest?: MemoryManifest;

    @Field({ textLength: 128 })
    etag?: string;
}
