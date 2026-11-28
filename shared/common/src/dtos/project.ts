import { Data, DataType, ElementDto, Enum, Field } from "@clairejs/core";

import { AgentStatus } from "../agent";
import { ChannelStatus, KnowledgeKind, ProjectChannelType, ProjectStatus } from "../models/project";
import { Role } from "../roles";

//-- Route params for a project's sub-record: /project/:id/<kind>/:itemId. `id` is the project id.
@Data({ relaxed: true })
export class ProjectItemParams {
    @Field({ isRequired: true })
    id!: string;

    @Field({ isRequired: true })
    itemId!: string;
}

@Data()
export class ProjectAgentRef {
    @Field({ isRequired: true })
    id!: string;

    @Field({ isRequired: true })
    name!: string;
}

//-- A PM or engineer of the company, with the projects they are on (pickers, team lists, hand-over).
@Data()
export class ProjectAgent {
    @Field({ isRequired: true })
    id!: string;

    @Field({ isRequired: true })
    name!: string;

    @Field({ isRequired: true, ...Enum(Role) })
    role!: Role;

    @Field({ isRequired: true, ...Enum(AgentStatus) })
    status!: AgentStatus;

    @Field({ description: "Skill ids, without versions", isRequired: true, vectorProps: { elementDataType: DataType.STRING } })
    skills!: string[];

    @Field({ description: "Projects the agent is on", isRequired: true, ...ElementDto(ProjectAgentRef), vectorProps: { elementDataType: DataType.OBJECT } })
    projects!: ProjectAgentRef[];

    @Field({ description: "What the agent is doing now" })
    activity?: string;
}

@Data()
export class ProjectAgentsResponse {
    @Field({ isRequired: true, ...ElementDto(ProjectAgent), vectorProps: { elementDataType: DataType.OBJECT } })
    agents!: ProjectAgent[];
}

@Data()
export class ProjectSummary {
    @Field({ isRequired: true })
    id!: string;

    @Field({ isRequired: true })
    name!: string;

    @Field({})
    goal?: string;

    @Field({})
    repo?: string;

    @Field({ isRequired: true, ...Enum(ProjectStatus) })
    status!: ProjectStatus;

    @Field({ ...ElementDto(ProjectAgentRef) })
    pm?: ProjectAgentRef;

    @Field({ isRequired: true, ...ElementDto(ProjectAgentRef), vectorProps: { elementDataType: DataType.OBJECT } })
    engineers!: ProjectAgentRef[];

    @Field({ description: "Monthly budget in cents; unset = no budget" })
    budgetCents?: number;

    @Field({ isRequired: true })
    spendCents!: number;

    @Field({ isTimestamp: true })
    lastActivityAt?: number;

    @Field({ isRequired: true, isTimestamp: true })
    createdAt!: number;
}

@Data()
export class ProjectListResponse {
    @Field({ isRequired: true, ...ElementDto(ProjectSummary), vectorProps: { elementDataType: DataType.OBJECT } })
    projects!: ProjectSummary[];
}

@Data()
export class ProjectChannelInfo {
    @Field({ isRequired: true })
    id!: string;

    @Field({ isRequired: true, ...Enum(ProjectChannelType) })
    type!: ProjectChannelType;

    @Field({ isRequired: true, ...Enum(ChannelStatus) })
    status!: ChannelStatus;

    @Field({})
    space?: string;

    @Field({ isRequired: true })
    target!: string;

    @Field({})
    branch?: string;

    @Field({})
    azureProject?: string;

    @Field({})
    createIfMissing?: boolean;

    @Field({})
    inviteAgents?: boolean;

    @Field({})
    requireReview?: boolean;

    @Field({})
    syncWorkItems?: boolean;
}

@Data()
export class KnowledgeItemInfo {
    @Field({ isRequired: true })
    id!: string;

    @Field({ isRequired: true, ...Enum(KnowledgeKind) })
    kind!: KnowledgeKind;

    @Field({ isRequired: true })
    name!: string;

    @Field({})
    detail?: string;

    @Field({ description: "Display name of who added it" })
    addedBy?: string;

    @Field({ description: "Added by the signed-in user", isRequired: true })
    addedByYou!: boolean;

    @Field({ isRequired: true, isTimestamp: true })
    createdAt!: number;
}

@Data()
export class ProjectDetail extends ProjectSummary {
    @Field({ isRequired: true })
    askBeforeDeploy!: boolean;

    @Field({ isRequired: true })
    twoReviewers!: boolean;

    @Field({ description: "PM first, then engineers", isRequired: true, ...ElementDto(ProjectAgent), vectorProps: { elementDataType: DataType.OBJECT } })
    members!: ProjectAgent[];

    @Field({ isRequired: true, ...ElementDto(ProjectChannelInfo), vectorProps: { elementDataType: DataType.OBJECT } })
    channels!: ProjectChannelInfo[];

    @Field({ isRequired: true, ...ElementDto(KnowledgeItemInfo), vectorProps: { elementDataType: DataType.OBJECT } })
    knowledge!: KnowledgeItemInfo[];
}

@Data()
export class CreateProjectBody {
    @Field({ isRequired: true, textLength: 128 })
    name!: string;

    @Field({ textLength: 4096 })
    goal?: string;

    @Field({ description: "Project manager agent" })
    pmId?: string;

    @Field({ isRequired: true, vectorProps: { elementDataType: DataType.STRING } })
    engineerIds!: string[];
}

@Data()
export class UpdateProjectBody {
    @Field({ isRequired: true, textLength: 128 })
    name!: string;

    @Field({ isRequired: true, textLength: 4096 })
    goal!: string;
}

@Data()
export class UpdateProjectSettingsBody {
    @Field({ description: "Monthly budget in cents; 0 = no budget", isRequired: true })
    budgetCents!: number;

    @Field({ isRequired: true })
    askBeforeDeploy!: boolean;

    @Field({ isRequired: true })
    twoReviewers!: boolean;
}

@Data()
export class UpdateProjectStatusBody {
    @Field({ description: "true = pause the project, false = make it active again", isRequired: true })
    paused!: boolean;
}

@Data()
export class AddProjectMembersBody {
    @Field({ isRequired: true, vectorProps: { elementDataType: DataType.STRING } })
    agentIds!: string[];
}

@Data()
export class UnassignProjectMemberBody {
    @Field({ isRequired: true })
    agentId!: string;

    @Field({ description: "Teammate of the same role who takes over the pending work", isRequired: true })
    handOverTo!: string;
}

@Data()
export class KnowledgeItemBody {
    @Field({ isRequired: true, ...Enum(KnowledgeKind) })
    kind!: KnowledgeKind;

    @Field({ isRequired: true, textLength: 256 })
    name!: string;

    @Field({ textLength: 2048 })
    detail?: string;
}

@Data()
export class ProjectChannelBody {
    @Field({ isRequired: true, ...Enum(ProjectChannelType) })
    type!: ProjectChannelType;

    @Field({ textLength: 512 })
    space?: string;

    @Field({ isRequired: true, textLength: 256 })
    target!: string;

    @Field({ textLength: 128 })
    branch?: string;

    @Field({ textLength: 256 })
    azureProject?: string;

    //-- Azure DevOps personal access token: accepted but never stored here; secrets get their own store later.
    @Field({ textLength: 1024 })
    accessToken?: string;

    @Field({})
    createIfMissing?: boolean;

    @Field({})
    inviteAgents?: boolean;

    @Field({})
    requireReview?: boolean;

    @Field({})
    syncWorkItems?: boolean;
}
