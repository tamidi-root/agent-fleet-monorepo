import { Data, DataType, ElementDto, Field } from "@clairejs/core";

import { SettingsMemoryEmbedding } from "./company-settings";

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
}

@Data()
export class ManifestResponse {
    @Field({ description: "Unset: no manifest yet", ...ElementDto(MemoryManifest) })
    manifest?: MemoryManifest;

    @Field({ textLength: 128 })
    etag?: string;
}
