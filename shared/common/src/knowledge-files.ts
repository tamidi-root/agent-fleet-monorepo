import { KnowledgeFailure, KnowledgeFileGroup } from "./models/project";

//-- Knowledge files (docs/shared-memory-plan.md, "Knowledge files"): one file per item, encrypted in the browser (or on
//-- the agent's computer) and stored in the company's storage; turned into text on the processing agent's computer.

export const KNOWLEDGE_FILE_TYPES: Record<string, KnowledgeFileGroup> = {
    txt: KnowledgeFileGroup.TEXT,
    md: KnowledgeFileGroup.TEXT,
    csv: KnowledgeFileGroup.TEXT,
    docx: KnowledgeFileGroup.TEXT,
    pdf: KnowledgeFileGroup.PDF,
    png: KnowledgeFileGroup.IMAGE,
    jpg: KnowledgeFileGroup.IMAGE,
    jpeg: KnowledgeFileGroup.IMAGE,
    xlsx: KnowledgeFileGroup.XLSX,
};
export const KNOWLEDGE_FILE_ACCEPT = Object.keys(KNOWLEDGE_FILE_TYPES)
    .map((extension) => `.${extension}`)
    .join(",");

//-- the file's type group by its name; undefined: not a type knowledge takes
export const knowledgeFileGroup = (name: string): KnowledgeFileGroup | undefined => KNOWLEDGE_FILE_TYPES[name.split(".").pop()?.toLowerCase() ?? ""];

//-- an encrypted file is its plaintext and the AES-GCM tag
export const KNOWLEDGE_FILE_OVERHEAD = 16;

//-- knowledge/files/<random>, under the company's storage
export const KNOWLEDGE_FILE_KEY = /^files\/[A-Za-z0-9_-]{16,40}$/;

//-- the limits, set by the platform admin (SystemSetting); these are the defaults
export interface KnowledgeLimitValues {
    KNOWLEDGE_PDF_MAX_BYTES: number;
    KNOWLEDGE_IMAGE_MAX_BYTES: number;
    KNOWLEDGE_TEXT_MAX_BYTES: number;
    KNOWLEDGE_XLSX_MAX_BYTES: number;
    KNOWLEDGE_XLSX_MAX_ROWS: number;
    KNOWLEDGE_XLSX_MAX_COLUMNS: number;
}

export const KNOWLEDGE_LIMIT_DEFAULTS: KnowledgeLimitValues = {
    KNOWLEDGE_PDF_MAX_BYTES: 5 * 1024 * 1024,
    KNOWLEDGE_IMAGE_MAX_BYTES: 5 * 1024 * 1024,
    KNOWLEDGE_TEXT_MAX_BYTES: 3 * 1024 * 1024,
    KNOWLEDGE_XLSX_MAX_BYTES: 5 * 1024 * 1024,
    KNOWLEDGE_XLSX_MAX_ROWS: 1000,
    KNOWLEDGE_XLSX_MAX_COLUMNS: 100,
};

//-- the most an admin may set a file's size limit to
export const KNOWLEDGE_FILE_BYTES_CAP = 50 * 1024 * 1024;

export const KNOWLEDGE_LIMIT_KEYS = Object.keys(KNOWLEDGE_LIMIT_DEFAULTS) as (keyof KnowledgeLimitValues)[];

//-- the size limit for a type group
export const knowledgeSizeLimit = (limits: KnowledgeLimitValues, group: KnowledgeFileGroup): { key: keyof KnowledgeLimitValues; bytes: number } => {
    const key = ({
        [KnowledgeFileGroup.PDF]: "KNOWLEDGE_PDF_MAX_BYTES",
        [KnowledgeFileGroup.IMAGE]: "KNOWLEDGE_IMAGE_MAX_BYTES",
        [KnowledgeFileGroup.TEXT]: "KNOWLEDGE_TEXT_MAX_BYTES",
        [KnowledgeFileGroup.XLSX]: "KNOWLEDGE_XLSX_MAX_BYTES",
    } as const)[group];
    return { key, bytes: limits[key] };
};

//-- a failure that may pass is tried again; INVALID_RESULT only this many times
export const KNOWLEDGE_RETRYABLE = new Set<KnowledgeFailure>([KnowledgeFailure.MODEL_UNAVAILABLE, KnowledgeFailure.KEY_NOT_READY, KnowledgeFailure.STORAGE_UNAVAILABLE, KnowledgeFailure.INVALID_RESULT]);
export const KNOWLEDGE_INVALID_RESULT_TRIES = 3;

//-- the kept text of a processed version, beside the files: knowledge/<itemId>/v<version>.txt
export const knowledgeTextKey = (itemId: string, version: number) => `${itemId}/v${version}.txt`;
