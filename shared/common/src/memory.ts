import { AiProviderType } from "./models/ai-provider";

//-- Agent memory (design/memory-settings-plan.md). Each agent reads and writes only its own folder:
//-- `memory/<agentId>/` in the tenant's bucket, `tenants/<tenantId>/memory/<agentId>/` in platform storage.

export enum MemoryProvider {
    PLATFORM = "PLATFORM",
    AWS = "AWS",
    //-- kept for moving memory later; not offered yet
    GCP = "GCP",
    AZURE = "AZURE",
    S3_COMPATIBLE = "S3_COMPATIBLE",
}

export enum MemoryStatus {
    NOT_SET = "NOT_SET",
    ACTIVE = "ACTIVE",
    NOT_CHECKED = "NOT_CHECKED", //-- saved before access tests existed
    DISCONNECTED = "DISCONNECTED", //-- the tenant deleted the AWS stack
}

//-- moving an agent's memory to the company's default storage: its folder is copied, then the agent switches
export enum MemoryMoveStatus {
    COPYING = "COPYING", //-- the agent's memory writes pause until the copy finishes
    DONE = "DONE",
    FAILED = "FAILED",
    CANCELLED = "CANCELLED",
}

//-- a move in one of these blocks starting another, and pauses the agent's memory writes
export const OPEN_MOVE_STATUSES = [MemoryMoveStatus.COPYING, MemoryMoveStatus.FAILED];

export enum MemoryEmbedSource {
    LOCAL = "LOCAL", //-- the embedding service on the agent's computer
    PROVIDER = "PROVIDER", //-- the tenant's AI provider, charged to the agent's budget
}

//-- one line of the access test
export enum MemoryCheckId {
    ASSUME_ROLE = "ASSUME_ROLE",
    WRITE_OWN = "WRITE_OWN",
    READ_OWN = "READ_OWN",
    OTHER_REFUSED = "OTHER_REFUSED",
    VERSIONING = "VERSIONING",
}

export interface EmbedModel {
    model: string;
    dim: number;
}

export const LOCAL_EMBED_MODEL: EmbedModel = { model: "multilingual-e5-small", dim: 384 };

//-- providers with an embeddings API; LiteLLM takes any model name and its dimension
export const PROVIDER_EMBED_MODELS: Partial<Record<AiProviderType, EmbedModel[]>> = {
    [AiProviderType.OPENAI]: [
        { model: "text-embedding-3-small", dim: 1536 },
        { model: "text-embedding-3-large", dim: 3072 },
    ],
    [AiProviderType.GEMINI]: [{ model: "gemini-embedding-001", dim: 768 }],
    //-- Platform tokens: the launch catalog's embedding model
    [AiProviderType.PLATFORM]: [{ model: "text-embedding-3-small", dim: 1536 }],
};

export const embedsWith = (type: AiProviderType) => type === AiProviderType.LITELLM || !!PROVIDER_EMBED_MODELS[type]?.length;

export const MAX_EMBED_DIM = 8192;

//-- platform storage pricing: the first GB per company is free
export const GB_BYTES = 1024 ** 3;
export const MEMORY_FREE_BYTES = GB_BYTES;
export const MEMORY_PRICE_PER_GB_MONTH_CENTS = 10;

//-- charge for a month, from the average stored bytes over it
export const memoryChargeCents = (averageBytes: number) => Math.round((Math.max(0, averageBytes - MEMORY_FREE_BYTES) / GB_BYTES) * MEMORY_PRICE_PER_GB_MONTH_CENTS);

//-- a deleted agent's memory (platform storage) is kept this long, then deleted
export const MEMORY_RETENTION_DAYS = 90;

//-- platform storage region (Singapore)
export const PLATFORM_MEMORY_REGION = "ap-southeast-1";

//-- objects an agent writes in its own folder; the manifest only through the backend (conditional write)
//-- also in the agent's folder: chat files (encrypted in the browser, chat/<random>) and the knowledge documents it writes
//-- and the files a task's hand-in points to (screenshots, encrypted by the agent: tasks/<taskId>/<random>)
export const MEMORY_OBJECT_KEY = /^(ops\/\d{1,12}\.jsonl|snapshots\/v\d{1,9}\.json|chat\/[A-Za-z0-9_-]{16,40}|knowledge\/[A-Za-z0-9_-]{1,64}\.md|tasks\/[a-f0-9]{24}\/[A-Za-z0-9_-]{16,40})$/;
export const taskFileKey = (taskId: string) => new RegExp(`^tasks\\/${taskId}\\/[A-Za-z0-9_-]{16,40}$`);
export const MEMORY_LIST_PREFIXES = ["ops/", "snapshots/"] as const;
export const MEMORY_MANIFEST_KEY = "manifest.json";

//-- the access test writes as this agent, and tries another agent's folder
export const MEMORY_PROBE_AGENT = "_probe";
export const MEMORY_PROBE_OTHER_AGENT = "_probe-other";
