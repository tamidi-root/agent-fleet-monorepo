import { AbstractModel, Column, DataType, Enum, FK, Index, Model } from "@clairejs/core";

import type { Envelope } from "../crypto/envelope";
import { ChannelProvider } from "../project-channel";
import { Tenant } from "./tenant";

export enum ProjectStatus {
    ACTIVE = "ACTIVE",
    WAITING = "WAITING", //-- waiting on the owner (e.g. a proposed project)
    PAUSED = "PAUSED",
}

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

    @Column({ description: "Monthly budget in cents" })
    budgetCents?: number;

    @Column({ description: "Spend this month in cents" })
    spendCents?: number;

    @Column({ description: "Ask the owner before production deploys" })
    askBeforeDeploy?: boolean;

    @Column({ description: "Two reviewers on every pull request" })
    twoReviewers?: boolean;

    @Column({ isTimestamp: true })
    lastActivityAt?: number;
}

export enum ChannelStatus {
    CONNECTED = "CONNECTED",
    PENDING = "PENDING",
    NEEDS_APPROVAL = "NEEDS_APPROVAL",
    ERROR = "ERROR",
}

//-- Where a project's team talks and ships (design notes §10).
@Model()
@Index([["projectId", 1]])
export class ProjectChannel extends AbstractModel {
    @Column({ isRequired: true, ...FK({ model: Tenant }) })
    tenantId!: string;

    @Column({ isRequired: true, ...FK({ model: Project }) })
    projectId!: string;

    @Column({ isRequired: true, ...Enum(ChannelProvider) })
    channelType!: ChannelProvider;

    @Column({ isRequired: true, ...Enum(ChannelStatus) })
    status!: ChannelStatus;

    @Column({ description: "Envelope of the provider's settings, read by channelType (confidential)", isRequired: true, dataType: DataType.OBJECT })
    channelConfiguration!: Envelope;
}

export enum KnowledgeKind {
    GUIDELINE = "GUIDELINE",
    ASSET = "ASSET",
    REFERENCE = "REFERENCE",
}

//-- Context every agent on a project can refer to.
@Model()
@Index([["projectId", 1]])
export class KnowledgeItem extends AbstractModel {
    @Column({ isRequired: true, ...FK({ model: Tenant }) })
    tenantId!: string;

    @Column({ isRequired: true, ...FK({ model: Project }) })
    projectId!: string;

    @Column({ isRequired: true, ...Enum(KnowledgeKind) })
    kind!: KnowledgeKind;

    @Column({ description: "Envelope of the item's name and detail (KnowledgeContent; confidential)", isRequired: true, dataType: DataType.OBJECT })
    content!: Envelope;

    @Column({ description: "Who added it: a user id or an agent id" })
    addedBy?: string;
}
