import { Data, DataType, ElementDto, Enum, Field } from "@clairejs/core";

import { Envelope } from "../crypto/envelope";
import { AgentKeyInfo } from "./agent-key";
import { KnowledgeFailure, KnowledgeFileGroup, KnowledgeKind, KnowledgeState } from "../models/project";

//-- the knowledge file limits, as the platform admin set them (SystemSetting; KNOWLEDGE_LIMIT_DEFAULTS)
@Data()
export class KnowledgeLimits {
    @Field({ isRequired: true })
    KNOWLEDGE_PDF_MAX_BYTES!: number;

    @Field({ isRequired: true })
    KNOWLEDGE_IMAGE_MAX_BYTES!: number;

    @Field({ isRequired: true })
    KNOWLEDGE_TEXT_MAX_BYTES!: number;

    @Field({ isRequired: true })
    KNOWLEDGE_XLSX_MAX_BYTES!: number;

    @Field({ isRequired: true })
    KNOWLEDGE_XLSX_MAX_ROWS!: number;

    @Field({ isRequired: true })
    KNOWLEDGE_XLSX_MAX_COLUMNS!: number;
}

//-- a file item's file, as the platform keeps it (where, which type group, the encrypted size)
@Data()
export class KnowledgeFileInfo {
    @Field({ description: "files/<random>, from POST /knowledge/files", isRequired: true })
    objectKey!: string;

    @Field({ isRequired: true, ...Enum(KnowledgeFileGroup) })
    group!: KnowledgeFileGroup;

    @Field({ description: "The encrypted file's size in bytes", isRequired: true })
    size!: number;
}

//-- where an item is in its processing
@Data()
export class KnowledgeProcessing {
    @Field({ isRequired: true })
    version!: number;

    @Field({ description: "WAITING: no agent can process it now", isRequired: true, ...Enum(KnowledgeState) })
    state!: KnowledgeState;

    @Field({ description: "PROCESSING: who, since when" })
    claimedBy?: string;

    @Field({ isTimestamp: true })
    claimedAt?: number;

    @Field({ description: "Who processed it last, and when" })
    processedBy?: string;

    @Field({ description: "That agent's id (the console shows its avatar)" })
    processedById?: string;

    @Field({ isTimestamp: true })
    processedAt?: number;

    @Field({ description: "The version processed last (older than version: changed since)" })
    processedVersion?: number;

    @Field({ description: "The layer its entries are in: \"company\" or a project's id" })
    processedLayer?: string;

    @Field({ ...Enum(KnowledgeFailure) })
    failure?: KnowledgeFailure;

    @Field({ description: "TOO_LARGE: the limit it broke" })
    failureLimit?: string;

    @Field({ description: "FAILED, and it may pass: tried again from then", isTimestamp: true })
    retryAt?: number;
}

//-- Console → Knowledge: the company's knowledge and every project's, sealed (opened in the browser).
@Data()
export class KnowledgeEntry {
    @Field({ isRequired: true })
    id!: string;

    @Field({ description: "Unset: company knowledge" })
    projectId?: string;

    @Field({})
    projectName?: string;

    @Field({ isRequired: true, ...Enum(KnowledgeKind) })
    kind!: KnowledgeKind;

    @Field({ description: "Envelope of KnowledgeContent", isRequired: true, ...ElementDto(Envelope) })
    content!: Envelope;

    @Field({ description: "Who added it (a person or an agent)" })
    addedBy?: string;

    @Field({ description: "Their id: an agent's shows as its avatar" })
    addedById?: string;

    @Field({ description: "Who changed it last (a person or an agent)" })
    updatedBy?: string;

    @Field({ description: "Their id: an agent's shows as its avatar" })
    updatedById?: string;

    @Field({ isRequired: true, ...ElementDto(KnowledgeProcessing) })
    processing!: KnowledgeProcessing;

    @Field({ ...ElementDto(KnowledgeFileInfo) })
    file?: KnowledgeFileInfo;

    @Field({ isRequired: true, isTimestamp: true })
    createdAt!: number;

    @Field({ isRequired: true, isTimestamp: true })
    updatedAt!: number;
}

@Data()
export class KnowledgeListResponse {
    @Field({ isRequired: true, ...ElementDto(KnowledgeEntry), vectorProps: { elementDataType: DataType.OBJECT } })
    company!: KnowledgeEntry[];

    @Field({ description: "Every project's, newest change first", isRequired: true, ...ElementDto(KnowledgeEntry), vectorProps: { elementDataType: DataType.OBJECT } })
    projects!: KnowledgeEntry[];

    @Field({ description: "The keys of the agents that wrote any of it (past ones too): their signatures are checked in the browser", isRequired: true, ...ElementDto(AgentKeyInfo), vectorProps: { elementDataType: DataType.OBJECT } })
    keys!: AgentKeyInfo[];

    @Field({ isRequired: true, ...ElementDto(KnowledgeLimits) })
    limits!: KnowledgeLimits;
}

//-- a link to upload one encrypted knowledge file: refused over its type's limit
@Data()
export class KnowledgeFileBody {
    @Field({ isRequired: true, ...Enum(KnowledgeFileGroup) })
    group!: KnowledgeFileGroup;

    @Field({ description: "The encrypted file's size in bytes (the upload must be exactly this)", isRequired: true, rangeProps: { min: 1 } })
    size!: number;
}

@Data()
export class KnowledgeFileUpload {
    @Field({ isRequired: true })
    objectKey!: string;

    @Field({ description: "PUT the encrypted file here", isRequired: true })
    url!: string;

    @Field({ isRequired: true, isTimestamp: true })
    expiresAt!: number;
}

@Data()
export class SaveKnowledgeBody {
    @Field({ description: "Unset: company knowledge; changing it moves the item (sealed again for its new readers)" })
    projectId?: string;

    @Field({ isRequired: true, ...Enum(KnowledgeKind) })
    kind!: KnowledgeKind;

    @Field({ description: "Envelope of KnowledgeContent, under the item's context (knowledgeContext)", isRequired: true, ...ElementDto(Envelope) })
    content!: Envelope;

    @Field({ description: "A file item: its uploaded file (unset: direct text)", ...ElementDto(KnowledgeFileInfo) })
    file?: KnowledgeFileInfo;
}

//-- What an agent reads: the company's knowledge, and that of the projects it reads (members; the secretary all)
@Data()
export class RuntimeKnowledgeItem {
    @Field({ isRequired: true })
    id!: string;

    @Field({ description: "Unset: company knowledge" })
    projectId?: string;

    @Field({ isRequired: true, ...Enum(KnowledgeKind) })
    kind!: KnowledgeKind;

    @Field({ isRequired: true, ...ElementDto(Envelope) })
    content!: Envelope;

    @Field({})
    addedBy?: string;

    @Field({ isRequired: true, isTimestamp: true })
    updatedAt!: number;

    @Field({ isRequired: true, ...ElementDto(KnowledgeProcessing) })
    processing!: KnowledgeProcessing;

    @Field({ ...ElementDto(KnowledgeFileInfo) })
    file?: KnowledgeFileInfo;

    @Field({ description: "This agent may claim it now (it processes this item, and it is due)", isRequired: true })
    process!: boolean;
}

@Data()
export class RuntimeKnowledgeResponse {
    @Field({ isRequired: true, ...ElementDto(RuntimeKnowledgeItem), vectorProps: { elementDataType: DataType.OBJECT } })
    items!: RuntimeKnowledgeItem[];

    @Field({ description: "The agent may write company knowledge (the secretary)", isRequired: true })
    writesCompany!: boolean;

    @Field({ description: "Projects whose knowledge the agent may write", isRequired: true, vectorProps: { elementDataType: DataType.STRING } })
    writesProjects!: string[];

    @Field({ isRequired: true, ...ElementDto(KnowledgeLimits) })
    limits!: KnowledgeLimits;
}

//-- processing an item (docs/shared-memory-plan.md): claim it for its version, renew, then commit its batch or fail
@Data()
export class KnowledgeVersionBody {
    @Field({ isRequired: true })
    version!: number;
}

@Data()
export class KnowledgeClaim {
    @Field({ isRequired: true })
    version!: number;

    @Field({ description: "Renew before then", isRequired: true, isTimestamp: true })
    claimedUntil!: number;

    @Field({ description: "A file item: GET its encrypted file" })
    fileUrl?: string;

    @Field({ description: "PUT the version's kept text here (encrypted with the layer's key), before the commit", isRequired: true })
    textUrl!: string;
}

@Data()
export class KnowledgeCommitBody {
    @Field({ isRequired: true })
    version!: number;

    @Field({ description: "The batch of ops for the item's layer, encrypted with its key (as POST memory-layers/ops)", isRequired: true })
    data!: string;
}

@Data()
export class KnowledgeCommitted {
    @Field({ description: "The batch's number in the layer", isRequired: true })
    seq!: number;
}

@Data()
export class KnowledgeFailBody {
    @Field({ isRequired: true })
    version!: number;

    @Field({ isRequired: true, ...Enum(KnowledgeFailure) })
    failure!: KnowledgeFailure;

    @Field({ description: "TOO_LARGE: the limit it broke (a SystemSetting key)" })
    limit?: string;
}

//-- the kept text of the version processed last, for knowledge_read
@Data()
export class KnowledgeTextUrl {
    @Field({ isRequired: true })
    version!: number;

    @Field({ isRequired: true })
    url!: string;
}

//-- list_knowledge (a platform MCP tool): the knowledge an agent reads and where each item is in its processing; the
//-- name is sealed, opened on the agent's computer
@Data()
export class RuntimeKnowledgeState {
    @Field({ isRequired: true })
    id!: string;

    @Field({ description: "Unset: company knowledge" })
    projectId?: string;

    @Field({})
    projectName?: string;

    @Field({ isRequired: true, ...Enum(KnowledgeKind) })
    kind!: KnowledgeKind;

    @Field({ description: "Envelope of KnowledgeContent: its name is opened on the agent's computer", isRequired: true, ...ElementDto(Envelope) })
    content!: Envelope;

    @Field({ description: "text, or the file's type (PDF, IMAGE, TEXT, XLSX)", isRequired: true })
    type!: string;

    @Field({ isRequired: true, ...ElementDto(KnowledgeProcessing) })
    processing!: KnowledgeProcessing;
}

@Data()
export class RuntimeKnowledgeStates {
    @Field({ isRequired: true, ...ElementDto(RuntimeKnowledgeState), vectorProps: { elementDataType: DataType.OBJECT } })
    items!: RuntimeKnowledgeState[];
}

@Data()
export class RuntimeKnowledgeSaved {
    @Field({ isRequired: true })
    id!: string;
}
