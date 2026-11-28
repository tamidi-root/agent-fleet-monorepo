import { AbstractModel, Column, DataType, Enum, FK, Index, Model } from "@clairejs/core";

import { Tenant } from "./tenant";

export enum ProjectStatus {
    ACTIVE = "ACTIVE",
    WAITING = "WAITING", //-- waiting on the owner (e.g. a proposed project)
    PAUSED = "PAUSED",
}

@Model()
@Index([["tenantId", 1]])
@Index(
    [
        ["tenantId", 1],
        ["slug", 1],
    ],
    { unique: true },
)
export class Project extends AbstractModel {
    @Column({ isRequired: true, ...FK({ model: Tenant }) })
    tenantId!: string;

    @Column({ description: "Project id, derived from the name; never changes", isRequired: true, textLength: 64 })
    slug!: string;

    @Column({ isRequired: true, textLength: 128 })
    name!: string;

    @Column({ description: "What the project should achieve; the team reads this first", textLength: 4096 })
    goal?: string;

    @Column({ isRequired: true, ...Enum(ProjectStatus) })
    status!: ProjectStatus;

    @Column({ description: "Project manager agent" })
    pmId?: string;

    @Column({ description: "Engineer agents", vectorProps: { elementDataType: DataType.STRING } })
    engineerIds?: string[];

    @Column({ description: "Repository, from the code host channel", textLength: 256 })
    repo?: string;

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

export enum ProjectChannelType {
    SLACK = "SLACK",
    GOOGLE_CHAT = "GOOGLE_CHAT",
    GITHUB = "GITHUB",
    AZURE_DEVOPS = "AZURE_DEVOPS",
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

    @Column({ isRequired: true, ...Enum(ProjectChannelType) })
    type!: ProjectChannelType;

    @Column({ isRequired: true, ...Enum(ChannelStatus) })
    status!: ChannelStatus;

    @Column({ description: "Workspace, organization URL or space link", textLength: 512 })
    space?: string;

    @Column({ description: "Channel, repository or space name", isRequired: true, textLength: 256 })
    target!: string;

    @Column({ description: "Default branch (code hosts)", textLength: 128 })
    branch?: string;

    @Column({ description: "Create the channel / repository if it does not exist" })
    createIfMissing?: boolean;

    @Column({ description: "Invite all project agents" })
    inviteAgents?: boolean;

    @Column({ description: "Require agent review and acceptance before merge" })
    requireReview?: boolean;

    @Column({ description: "Azure DevOps project", textLength: 256 })
    azureProject?: string;

    @Column({ description: "Sync work items with project tasks (Azure DevOps)" })
    syncWorkItems?: boolean;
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

    @Column({ isRequired: true, textLength: 256 })
    name!: string;

    @Column({ description: "Link, or a short note on what it holds", textLength: 2048 })
    detail?: string;

    @Column({ description: "Who added it: a user id or an agent id" })
    addedBy?: string;
}
