import { Data, DataType, ElementDto, Enum, Field } from "@clairejs/core";

import { AgentStatus, WindDownIntent } from "../agent";
import type { AgentChannelProvider } from "../agent-channel";
import { ComputerKind, ComputerStatus } from "../models/computer";
import { Role } from "../roles";
import { TenantSetup } from "./tenant";

//-- hire forms: the platform skill catalog and what each role comes with

@Data()
export class CatalogSkill {
    @Field({ isRequired: true })
    skillId!: string;

    @Field({ isRequired: true })
    displayName!: string;

    @Field({})
    description?: string;

    @Field({ isRequired: true })
    currentVersion!: number;

    @Field({ description: "The company's own skill (Knowledge & Skills → Skills)" })
    company?: boolean;
}

@Data()
export class CatalogPack {
    @Field({ isRequired: true })
    id!: string;

    @Field({ isRequired: true })
    name!: string;

    @Field({})
    description?: string;

    @Field({ isRequired: true, vectorProps: { elementDataType: DataType.STRING } })
    skillIds!: string[];
}

@Data()
export class RoleSkills {
    @Field({ isRequired: true, ...Enum(Role) })
    role!: Role;

    @Field({ description: "Come with the role; cannot be removed", isRequired: true, vectorProps: { elementDataType: DataType.STRING } })
    required!: string[];

    @Field({ description: "Packs ticked by default on hire (CatalogPack ids)", isRequired: true, vectorProps: { elementDataType: DataType.STRING } })
    suggestedPackIds!: string[];
}

@Data()
export class HireCatalog {
    @Field({ isRequired: true, ...ElementDto(CatalogSkill), vectorProps: { elementDataType: DataType.OBJECT } })
    skills!: CatalogSkill[];

    @Field({ isRequired: true, ...ElementDto(RoleSkills), vectorProps: { elementDataType: DataType.OBJECT } })
    roles!: RoleSkills[];

    @Field({ description: "Every skill pack: picking one ticks its skills", isRequired: true, ...ElementDto(CatalogPack), vectorProps: { elementDataType: DataType.OBJECT } })
    packs!: CatalogPack[];

    @Field({ description: "Default monthly budget for a new agent, cents", isRequired: true })
    budgetCents!: number;

    @Field({ isRequired: true })
    hasSecretary!: boolean;

    @Field({ description: "Agents on the team (not deleted)", isRequired: true })
    agentCount!: number;

    @Field({ isRequired: true })
    maxAgents!: number;

    @Field({ description: "Every item must be done before an agent can be set up", isRequired: true, ...ElementDto(TenantSetup) })
    setup!: TenantSetup;
}

@Data()
export class HireAgentBody {
    @Field({ isRequired: true, textLength: 64 })
    name!: string;

    @Field({ textLength: 2048 })
    personality?: string;

    @Field({ isRequired: true, ...Enum(Role) })
    role!: Role;

    @Field({ description: "Additional skill ids; required skills are added by the server", isRequired: true, vectorProps: { elementDataType: DataType.STRING } })
    skills!: string[];

    @Field({ description: "Uploaded avatar, temporary key from /upload/images", textLength: 256 })
    avatar?: string;
}

@Data()
export class HireAgentResponse {
    @Field({ isRequired: true })
    id!: string;
}

//-- team list

@Data()
export class TeamAgent {
    @Field({ isRequired: true })
    id!: string;

    @Field({ isRequired: true })
    name!: string;

    @Field({ isRequired: true, ...Enum(Role) })
    role!: Role;

    @Field({ isRequired: true, ...Enum(AgentStatus) })
    status!: AgentStatus;

    @Field({ description: "Public URL of the avatar image" })
    avatarUrl?: string;

    @Field({})
    activity?: string;

    @Field({ description: "Skill ids, without versions", isRequired: true, vectorProps: { elementDataType: DataType.STRING } })
    skills!: string[];

    @Field({})
    computerName?: string;

    @Field({ description: "Providers of the agent's connected chat channels, each once", isRequired: true, vectorProps: { elementDataType: DataType.STRING } })
    channels!: AgentChannelProvider[];

    @Field({ description: "Providers of the agent's chat channels that failed to connect, each once: shown so the tenant owner fixes them", isRequired: true, vectorProps: { elementDataType: DataType.STRING } })
    failedChannels!: AgentChannelProvider[];

    @Field({})
    projectName?: string;

    @Field({ isRequired: true })
    inboxCount!: number;

    @Field({ isRequired: true })
    spendCents!: number;

    @Field({ isRequired: true })
    budgetCents!: number;

    @Field({ description: "Its latest task stopped when its monthly budget ran out, waiting for the tenant owner to continue it" })
    cappedTaskId?: string;

    @Field({ description: "The runtime version its computer last reported: version + build, e.g. 0.1.0+7df4846" })
    runtimeVersion?: string;
}

@Data()
export class TeamList {
    @Field({ isRequired: true, ...ElementDto(TeamAgent), vectorProps: { elementDataType: DataType.OBJECT } })
    agents!: TeamAgent[];
}

//-- agent detail

@Data()
export class AgentSkill {
    @Field({ isRequired: true })
    skillId!: string;

    @Field({ description: "Pinned version", isRequired: true })
    version!: number;

    @Field({ description: "Current catalog version; unset when the skill left the catalog" })
    currentVersion?: number;

    @Field({ isRequired: true })
    required!: boolean;
}

@Data()
export class AgentComputer {
    @Field({ isRequired: true })
    id!: string;

    @Field({ isRequired: true })
    name!: string;

    @Field({ ...Enum(ComputerKind) })
    kind?: ComputerKind;

    @Field({ isRequired: true, ...Enum(ComputerStatus) })
    status!: ComputerStatus;
}

@Data()
export class AgentDetail {
    @Field({ isRequired: true })
    id!: string;

    @Field({ isRequired: true })
    name!: string;

    @Field({})
    personality?: string;

    @Field({ description: "Public URL of the avatar image" })
    avatarUrl?: string;

    @Field({ isRequired: true, ...Enum(Role) })
    role!: Role;

    @Field({ isRequired: true, ...Enum(AgentStatus) })
    status!: AgentStatus;

    @Field({ isRequired: true, ...ElementDto(AgentSkill), vectorProps: { elementDataType: DataType.OBJECT } })
    skills!: AgentSkill[];

    @Field({ isRequired: true })
    autoUpdateSkills!: boolean;

    @Field({ isRequired: true })
    budgetCents!: number;

    @Field({ isRequired: true })
    spendCents!: number;

    @Field({})
    activity?: string;

    @Field({})
    projectName?: string;

    @Field({ isRequired: true })
    inboxCount!: number;

    @Field({ isTimestamp: true })
    lastActiveAt?: number;

    @Field({ ...ElementDto(AgentComputer) })
    computer?: AgentComputer;

    @Field({ isTimestamp: true })
    computerSince?: number;

    @Field({ description: "The runtime version its computer last reported: version + build, e.g. 0.1.0+7df4846" })
    runtimeVersion?: string;

    @Field({ isTimestamp: true, description: "When the runtime last reported" })
    runtimeSeenAt?: number;

    @Field({ description: "Winding down: what completes once it has finished its work", ...Enum(WindDownIntent) })
    windDown?: WindDownIntent;

    @Field({ isTimestamp: true })
    windDownSince?: number;

    @Field({ description: "It never worked nor received messages, so it can be deleted; otherwise only deactivated", isRequired: true })
    deletable!: boolean;

    @Field({ isRequired: true, isTimestamp: true })
    createdAt!: number;
}

@Data()
export class UpdateAgentBody {
    @Field({ textLength: 64 })
    name?: string;

    @Field({ textLength: 2048 })
    personality?: string;

    @Field({ description: "Monthly budget in cents" })
    budgetCents?: number;

    @Field({})
    autoUpdateSkills?: boolean;

    @Field({ description: "Additional skill ids; required skills stay", vectorProps: { elementDataType: DataType.STRING } })
    skills?: string[];

    @Field({ description: "New avatar, temporary key from /upload/images", textLength: 256 })
    avatar?: string;

    @Field({ description: "Remove the avatar" })
    removeAvatar?: boolean;
}

//-- computer assignment: one agent per computer

@Data()
export class ComputerOption {
    @Field({ isRequired: true })
    id!: string;

    @Field({ isRequired: true })
    name!: string;

    @Field({ ...Enum(ComputerKind) })
    kind?: ComputerKind;

    @Field({})
    os?: string;

    @Field({})
    arch?: string;

    @Field({})
    cores?: number;

    @Field({})
    memoryGb?: number;

    @Field({ isRequired: true, ...Enum(ComputerStatus) })
    status!: ComputerStatus;

    @Field({ description: "Agent using it; unset = free" })
    agentId?: string;

    @Field({})
    agentName?: string;

    @Field({ description: "A container runtime was found at registration", isRequired: true })
    ready!: boolean;

    @Field({ isRequired: true })
    browser!: boolean;

    @Field({ isTimestamp: true })
    lastSeenAt?: number;
}

@Data()
export class ComputerOptions {
    @Field({ isRequired: true, ...ElementDto(ComputerOption), vectorProps: { elementDataType: DataType.OBJECT } })
    computers!: ComputerOption[];
}

@Data()
export class AssignComputerBody {
    @Field({ isRequired: true })
    computerId!: string;
}
