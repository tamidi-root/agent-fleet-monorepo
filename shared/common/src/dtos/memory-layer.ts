import { Data, DataType, ElementDto, Field } from "@clairejs/core";

import { Envelope } from "../crypto/envelope";
import { AgentKeyInfo } from "./agent-key";
import { MemoryObjectLink } from "./memory";

//-- Shared memory layers, as an agent reads and writes them (docs/shared-memory-plan.md). A layer is named by its
//-- project; none is the company's.

export const LAYER_OP_KEY = /^ops\/\d{1,12}\.jsonl$/;
export const LAYER_SNAPSHOT_KEY = /^snapshots\/v\d{1,9}\.json$/;
//-- one batch of ops, as the computer encrypted it: the platform stores it as it is
export const LAYER_BATCH_MAX = 4_000_000;

@Data()
export class RuntimeMemoryLayer {
    @Field({ description: "None: the company's layer" })
    projectId?: string;

    @Field({ description: "The last op's number", isRequired: true })
    seq!: number;

    @Field({ description: "The layer's key, sealed for its readers; none until its first writer makes one", ...ElementDto(Envelope) })
    key?: Envelope;

    @Field({ description: "The current snapshot's version" })
    snapshotVersion?: number;

    @Field({ description: "The last op the snapshot holds" })
    snapshotSeq?: number;

    @Field({ description: "This agent adds to the layer", isRequired: true })
    writes!: boolean;

    @Field({ description: "This agent writes the layer's snapshots: one agent per layer", isRequired: true })
    compacts!: boolean;

    @Field({ description: "The agents that read it: a new key is sealed for them", isRequired: true, vectorProps: { elementDataType: DataType.STRING } })
    readers!: string[];
}

@Data()
export class RuntimeMemoryLayersResponse {
    @Field({ description: "The company's default memory storage is working: layers can be read and written", isRequired: true })
    ready!: boolean;

    @Field({ isRequired: true, ...ElementDto(RuntimeMemoryLayer), vectorProps: { elementDataType: DataType.OBJECT } })
    layers!: RuntimeMemoryLayer[];
}

@Data()
export class MemoryLayerKeyBody {
    @Field({ description: "None: the company's layer" })
    projectId?: string;

    @Field({ isRequired: true, ...ElementDto(Envelope) })
    key!: Envelope;
}

@Data()
export class MemoryLayerOpsBody {
    @Field({ description: "None: the company's layer" })
    projectId?: string;

    @Field({ description: "The batch, encrypted with the layer's key (JSON text)", isRequired: true, textLength: LAYER_BATCH_MAX })
    data!: string;
}

@Data()
export class MemoryLayerOpsResponse {
    @Field({ description: "The batch's number", isRequired: true })
    seq!: number;
}

@Data()
export class MemoryLayerUrlsBody {
    @Field({ description: "None: the company's layer" })
    projectId?: string;

    @Field({ description: "ops/<n>.jsonl or snapshots/v<n>.json", isRequired: true, vectorProps: { elementDataType: DataType.STRING, maxLength: 200 } })
    keys!: string[];
}

@Data()
export class MemoryLayerUrl {
    @Field({ isRequired: true })
    key!: string;

    @Field({ isRequired: true })
    url!: string;
}

@Data()
export class MemoryLayerUrlsResponse {
    @Field({ isRequired: true, ...ElementDto(MemoryLayerUrl), vectorProps: { elementDataType: DataType.OBJECT } })
    urls!: MemoryLayerUrl[];
}

@Data()
export class MemoryLayerSnapshotUrlBody {
    @Field({ description: "None: the company's layer" })
    projectId?: string;

    @Field({ description: "The new snapshot's version: one more than the current", isRequired: true })
    version!: number;
}

@Data()
export class MemoryLayerSnapshotBody {
    @Field({ description: "None: the company's layer" })
    projectId?: string;

    @Field({ description: "The snapshot just uploaded", isRequired: true })
    version!: number;

    @Field({ description: "The last op it holds", isRequired: true })
    seq!: number;
}

//-- the console's view of a shared layer (the knowledge graph): its key, latest snapshot and the ops after it, opened in
//-- the tenant owner's browser with the company key
@Data()
export class ConsoleMemoryLayer {
    @Field({ description: "The layer's key, sealed for its readers and the company key (unset: nothing written yet)", ...ElementDto(Envelope) })
    key?: Envelope;

    @Field({ isRequired: true })
    seq!: number;

    @Field({ description: "The latest snapshot (snapshots/v<n>.json)", ...ElementDto(MemoryObjectLink) })
    snapshot?: MemoryObjectLink;

    @Field({ description: "The ops after the snapshot, oldest first", isRequired: true, ...ElementDto(MemoryObjectLink), vectorProps: { elementDataType: DataType.OBJECT } })
    ops!: MemoryObjectLink[];

    @Field({ description: "More ops than listed (the oldest are listed)", isRequired: true })
    truncated!: boolean;

    @Field({ description: "The keys of the agents that may have written it: the key's signature is checked against them", isRequired: true, ...ElementDto(AgentKeyInfo), vectorProps: { elementDataType: DataType.OBJECT } })
    keys!: AgentKeyInfo[];
}

@Data()
export class ConsoleMemoryLayerQuery {
    @Field({ description: "Unset: the company's" })
    projectId?: string;
}
