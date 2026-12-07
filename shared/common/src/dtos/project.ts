import { Data, DataType, ElementDto, Enum, Field } from "@clairejs/core";

import { AgentStatus } from "../agent";
import { ProjectStatus } from "../models/project";
import { ProjectConnectorInfo } from "./connector";
import { Envelope } from "../crypto/envelope";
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

    @Field({ description: "Its profile picture" })
    avatarUrl?: string;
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

    @Field({ description: "Its profile picture" })
    avatarUrl?: string;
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

    @Field({ description: "Envelope of the goal text", ...ElementDto(Envelope) })
    goal?: Envelope;

    @Field({ description: "Its code host connectors (GitHub, Azure DevOps), for the repositories in the list", isRequired: true, ...ElementDto(ProjectConnectorInfo), vectorProps: { elementDataType: DataType.OBJECT } })
    codeHosts!: ProjectConnectorInfo[];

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

//-- an environment a project is deployed to (docs/agent-git-access-plan.md §3.2)
@Data()
export class ProjectEnvironmentInfo {
    @Field({ description: "Lowercase letters, digits and dashes: staging, production, …", isRequired: true, textLength: 32 })
    name!: string;

    @Field({ description: "The URL, sealed; context contentContext.projectEnvironment(tenant, project, name)", isRequired: true, ...ElementDto(Envelope) })
    url!: Envelope;

    @Field({ description: "The PM may acceptance-test it; on production only the tenant owner turns it on", isRequired: true })
    pmMayTest!: boolean;
}

@Data()
export class ProjectListResponse {
    @Field({ isRequired: true, ...ElementDto(ProjectSummary), vectorProps: { elementDataType: DataType.OBJECT } })
    projects!: ProjectSummary[];
}

@Data()
export class ProjectDetail extends ProjectSummary {
    @Field({ description: "Its features (the tags its tasks carry)", isRequired: true, vectorProps: { elementDataType: DataType.STRING } })
    tags!: string[];

    @Field({ isRequired: true })
    askBeforeDeploy!: boolean;

    @Field({ description: "Where it is deployed", isRequired: true, ...ElementDto(ProjectEnvironmentInfo), vectorProps: { elementDataType: DataType.OBJECT } })
    environments!: ProjectEnvironmentInfo[];

    @Field({ description: "PM first, then engineers", isRequired: true, ...ElementDto(ProjectAgent), vectorProps: { elementDataType: DataType.OBJECT } })
    members!: ProjectAgent[];

    @Field({ description: "The connectors it uses, with its settings for each", isRequired: true, ...ElementDto(ProjectConnectorInfo), vectorProps: { elementDataType: DataType.OBJECT } })
    connectors!: ProjectConnectorInfo[];

    @Field({ description: "Whether it has any task: a project with tasks can't be deleted", isRequired: true })
    hasTasks!: boolean;
}

@Data()
export class CreateProjectBody {
    @Field({ isRequired: true, textLength: 128 })
    name!: string;

    @Field({ description: "Project manager agent" })
    pmId?: string;

    @Field({ isRequired: true, vectorProps: { elementDataType: DataType.STRING } })
    engineerIds!: string[];
}

@Data()
export class UpdateProjectBody {
    @Field({ isRequired: true, textLength: 128 })
    name!: string;

    @Field({ description: "Envelope of the goal text; unset clears it", ...ElementDto(Envelope) })
    goal?: Envelope;
}

@Data()
export class UpdateProjectSettingsBody {
    @Field({ description: "Monthly budget in cents; 0 = no budget", isRequired: true })
    budgetCents!: number;

    @Field({ isRequired: true })
    askBeforeDeploy!: boolean;
}

//-- the project's environments, all of them (replaces the list): by the tenant owner, or by the project's PM
@Data()
export class SetProjectEnvironmentsBody {
    @Field({ isRequired: true, ...ElementDto(ProjectEnvironmentInfo), vectorProps: { elementDataType: DataType.OBJECT, maxLength: 10 } })
    environments!: ProjectEnvironmentInfo[];
}

@Data()
export class RuntimeEnvironmentsResponse {
    @Field({ isRequired: true, ...ElementDto(ProjectEnvironmentInfo), vectorProps: { elementDataType: DataType.OBJECT } })
    environments!: ProjectEnvironmentInfo[];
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

