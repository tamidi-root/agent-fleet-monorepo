import { AbstractModel, Column, DataType, Enum, FK, Index, Model } from "@clairejs/core";

import type { Envelope } from "../crypto/envelope";
import { Tenant } from "./tenant";

export enum ProjectStatus {
    ACTIVE = "ACTIVE",
    WAITING = "WAITING", //-- waiting on the owner (e.g. a proposed project)
    PAUSED = "PAUSED",
}

//-- An environment a project is deployed to (docs/agent-git-access-plan.md §3.2). Set by the tenant owner or the
//-- project's PM; only the tenant owner lets the PM test the one named production.
export interface ProjectEnvironment {
    //-- lowercase: staging, production, …
    name: string;
    //-- the URL, sealed; context contentContext.projectEnvironment(tenant, project, name)
    url: Envelope;
    //-- the PM may acceptance-test it
    pmMayTest: boolean;
}

export const PRODUCTION_ENVIRONMENT = "production";
export const PROJECT_ENVIRONMENTS_MAX = 10;
export const PROJECT_ENVIRONMENT_NAME = /^[a-z0-9][a-z0-9-]{0,31}$/;

@Model()
@Index([["tenantId", 1]])
export class Project extends AbstractModel {
    @Column({ isRequired: true, ...FK({ model: Tenant }) })
    tenantId!: string;

    @Column({ isRequired: true, textLength: 128 })
    name!: string;

    @Column({ description: "What the project should achieve (envelope of the text; confidential)", dataType: DataType.OBJECT })
    goal?: Envelope;

    @Column({ isRequired: true, ...Enum(ProjectStatus) })
    status!: ProjectStatus;

    @Column({ description: "Project manager agent" })
    pmId?: string;

    @Column({ description: "Engineer agents", vectorProps: { elementDataType: DataType.STRING } })
    engineerIds?: string[];

    @Column({ description: "Its features, the tags its tasks carry (the PM decides them; plain, not sealed)", vectorProps: { elementDataType: DataType.STRING } })
    tags?: string[];

    @Column({ description: "Monthly budget in cents" })
    budgetCents?: number;

    @Column({ description: "Spend this month in cents" })
    spendCents?: number;

    @Column({ description: "Ask the owner before production deploys" })
    askBeforeDeploy?: boolean;

    @Column({ description: "Where it is deployed (ProjectEnvironment: name and pmMayTest in the clear, the URL sealed)", vectorProps: { elementDataType: DataType.OBJECT } })
    environments?: ProjectEnvironment[];

    @Column({ isTimestamp: true })
    lastActivityAt?: number;
}



export enum KnowledgeKind {
    GUIDELINE = "GUIDELINE",
    ASSET = "ASSET",
    REFERENCE = "REFERENCE",
}

//-- Where an item is in its processing into shared memory (docs/shared-memory-plan.md, "Processing knowledge"). Stored:
//-- PENDING, PROCESSING, PROCESSED, FAILED, REMOVING; WAITING is shown for a PENDING item no agent can process now.
export enum KnowledgeState {
    WAITING = "WAITING",
    PENDING = "PENDING",
    PROCESSING = "PROCESSING",
    PROCESSED = "PROCESSED",
    FAILED = "FAILED",
    REMOVING = "REMOVING",
}

//-- why an item couldn't be processed (the platform keeps no text from it): shown in words in the console
export enum KnowledgeFailure {
    UNSUPPORTED_TYPE = "UNSUPPORTED_TYPE",
    UNREADABLE_FILE = "UNREADABLE_FILE",
    PASSWORD_PROTECTED = "PASSWORD_PROTECTED",
    NO_TEXT = "NO_TEXT",
    TOO_LARGE = "TOO_LARGE",
    NOTHING_EXTRACTED = "NOTHING_EXTRACTED",
    MODEL_UNAVAILABLE = "MODEL_UNAVAILABLE",
    KEY_NOT_READY = "KEY_NOT_READY",
    STORAGE_UNAVAILABLE = "STORAGE_UNAVAILABLE",
    INVALID_RESULT = "INVALID_RESULT",
}

//-- a knowledge file's type, as its size limit applies (a .docx is a text file)
export enum KnowledgeFileGroup {
    PDF = "PDF",
    IMAGE = "IMAGE",
    TEXT = "TEXT",
    XLSX = "XLSX",
}

//-- Knowledge (Console → Knowledge): a project's, read by its members and the secretary; or the company's (no project),
//-- read by every agent. Written by the owner, the secretary anywhere, a PM in its own projects.
@Model()
@Index([["projectId", 1]])
@Index([["tenantId", 1]])
export class KnowledgeItem extends AbstractModel {
    @Column({ isRequired: true, ...FK({ model: Tenant }) })
    tenantId!: string;

    @Column({ description: "Unset: company knowledge", ...FK({ model: Project }) })
    projectId?: string;

    @Column({ isRequired: true, ...Enum(KnowledgeKind) })
    kind!: KnowledgeKind;

    @Column({ description: "Envelope of the item's name and detail (KnowledgeContent; confidential)", isRequired: true, dataType: DataType.OBJECT })
    content!: Envelope;

    @Column({ description: "Who added it: a user id or an agent id" })
    addedBy?: string;

    @Column({ description: "Who changed it last: a user id or an agent id" })
    updatedBy?: string;

    //-- processing (unset on items from before it: version 1, PENDING)
    @Column({ description: "Raised by every change and every 'process again': a claim for an older one can't commit" })
    version?: number;

    @Column({ ...Enum(KnowledgeState) })
    state?: KnowledgeState;

    @Column({ description: "When it became PENDING: a project's PM has a while to take it before the secretary may", isTimestamp: true })
    pendingSince?: number;

    @Column({ description: "The agent processing it" })
    claimedBy?: string;

    @Column({ isTimestamp: true })
    claimedAt?: number;

    @Column({ description: "The claim ends unless renewed", isTimestamp: true })
    claimedUntil?: number;

    @Column({ description: "The agent that processed it last" })
    processedBy?: string;

    @Column({ isTimestamp: true })
    processedAt?: number;

    @Column({ description: "The version processed last: its entries are in the layer" })
    processedVersion?: number;

    @Column({ description: "The layer its entries are in: \"company\" or a project's id (an item moved to another project is retired there)", textLength: 64 })
    processedLayer?: string;

    @Column({ ...Enum(KnowledgeFailure) })
    failure?: KnowledgeFailure;

    @Column({ description: "TOO_LARGE: the limit it broke (a SystemSetting key)", textLength: 64 })
    failureLimit?: string;

    @Column({ description: "Failures of this version in a row" })
    failures?: number;

    @Column({ description: "A failure that may pass is tried again from then", isTimestamp: true })
    retryAt?: number;

    //-- a file item: where its encrypted file is (knowledge/files/<random> in the company's storage); its name and key
    //-- are in the sealed content
    @Column({ textLength: 64 })
    fileKey?: string;

    @Column({ ...Enum(KnowledgeFileGroup) })
    fileGroup?: KnowledgeFileGroup;

    @Column({ description: "The encrypted file's size in bytes" })
    fileSize?: number;
}
