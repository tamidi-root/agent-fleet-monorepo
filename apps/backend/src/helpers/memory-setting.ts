import { createHash } from "crypto";

import { AiProviderType, LOCAL_EMBED_MODEL, MemoryEmbedSource, MemoryProvider, MemoryStatus, type SettingsMemoryEmbedding } from "common";

//-- The setting fields of a MemorySetting: storage + embeddings. Two records of a company never have the same ones.
export interface StorageFields {
    provider?: string;
    bucket?: string;
    location?: string;
    principal?: string;
    extra?: string;
}

export interface EmbedFields {
    embedSource: string;
    embedProvider?: string;
    embedModel: string;
    embedDim: number;
}

export type SettingFields = StorageFields & EmbedFields;

export const LOCAL_EMBED_FIELDS: EmbedFields = { embedSource: MemoryEmbedSource.LOCAL, embedModel: LOCAL_EMBED_MODEL.model, embedDim: LOCAL_EMBED_MODEL.dim };

export const storageFieldsOf = (fields: StorageFields): StorageFields => ({
    provider: fields.provider || undefined,
    bucket: fields.bucket || undefined,
    location: fields.location || undefined,
    principal: fields.principal || undefined,
    extra: fields.extra || undefined,
});

export const embedFieldsOf = (fields: EmbedFields): EmbedFields => ({
    embedSource: fields.embedSource,
    embedProvider: fields.embedProvider || undefined,
    embedModel: fields.embedModel,
    embedDim: fields.embedDim,
});

//-- identity of a configuration within a company; the migration that created the records uses the same order
export const settingKeyOf = (fields: SettingFields) => {
    const values = [
        fields.provider,
        fields.bucket,
        fields.location,
        fields.principal,
        fields.extra,
        fields.embedSource,
        fields.embedProvider,
        fields.embedModel,
        fields.embedDim,
    ].map((value) => (value === undefined || value === null || value === "" ? null : value));
    return createHash("sha256").update(JSON.stringify(values)).digest("hex");
};

const PLATFORM_KEYS: (keyof StorageFields)[] = ["provider"];
const AWS_KEYS: (keyof StorageFields)[] = ["provider", "bucket", "location", "principal", "extra"];

//-- the same storage: platform storage is one place per company; AWS is the same bucket reached through the same role
export const sameStorage = (a: StorageFields, b: StorageFields) => {
    if (!a.provider || a.provider !== b.provider) {
        return false;
    }
    const keys = a.provider === MemoryProvider.PLATFORM ? PLATFORM_KEYS : AWS_KEYS;
    return keys.every((key) => (a[key] || undefined) === (b[key] || undefined));
};

const isAiProvider = (value?: string): value is AiProviderType => Object.values<string>(AiProviderType).includes(value || "");
export const isMemoryProvider = (value?: string): value is MemoryProvider => Object.values<string>(MemoryProvider).includes(value || "");

export const embeddingOf = (fields?: Partial<EmbedFields>): SettingsMemoryEmbedding => {
    if (fields?.embedSource === MemoryEmbedSource.PROVIDER && isAiProvider(fields.embedProvider) && fields.embedModel && fields.embedDim) {
        return { source: MemoryEmbedSource.PROVIDER, provider: fields.embedProvider, model: fields.embedModel, dim: fields.embedDim };
    }
    return { source: MemoryEmbedSource.LOCAL, ...LOCAL_EMBED_MODEL };
};

export const statusOf = (setting?: StorageFields & { verifiedAt?: number; disconnectedAt?: number }): MemoryStatus => {
    if (!setting || !isMemoryProvider(setting.provider)) {
        return MemoryStatus.NOT_SET;
    }
    if (setting.disconnectedAt) {
        return MemoryStatus.DISCONNECTED;
    }
    return setting.verifiedAt || setting.provider === MemoryProvider.PLATFORM ? MemoryStatus.ACTIVE : MemoryStatus.NOT_CHECKED;
};

export const storageLabel = (storage: StorageFields) => (storage.provider === MemoryProvider.PLATFORM ? "Platform storage" : `AWS S3 · ${storage.bucket || ""}`.slice(0, 256));
