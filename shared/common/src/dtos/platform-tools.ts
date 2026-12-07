import { Data, DataType, ElementDto, Enum, Field } from "@clairejs/core";

import { AgentStatus } from "../agent";
import { ConnectionStatus, ConnectorAccess, ConnectorKind } from "../connector";
import { Envelope } from "../crypto/envelope";
import { ProjectStatus } from "../models/project";
import { ProjectEnvironmentInfo } from "./project";
import { Role } from "../roles";

//-- What an agent can look up about its company through the platform's MCP tools (backend: @McpTool endpoints under
//-- /agent-runtime). Public information only: never a credential, a budget or another agent's secrets. A sealed field
//-- (a project's goal) stays sealed: the agent's runtime opens it.

@Data()
export class RuntimeCompany {
    @Field({ isRequired: true })
    name!: string;

    @Field({ description: "The company owner, a person" })
    ownerName?: string;
}

@Data()
export class RuntimeOwner {
    @Field({ description: "The owner's user id (a console message from this user is the owner)", isRequired: true })
    id!: string;

    @Field({ description: "The company owner's name" })
    name?: string;

    @Field({
        description: "The owner's email addresses: the only identity that counts as the owner, and only when it is verified (an email with a valid, aligned DKIM signature; a channel account bound to one of these)",
        isRequired: true,
        vectorProps: { elementDataType: DataType.STRING },
    })
    emails!: string[];
}

@Data()
export class RuntimeMemberRef {
    @Field({ isRequired: true })
    id!: string;

    @Field({ isRequired: true })
    name!: string;
}

@Data()
export class RuntimeMemberProject {
    @Field({ isRequired: true })
    id!: string;

    @Field({ isRequired: true })
    name!: string;

    @Field({ description: "This member is the project's PM", isRequired: true })
    manages!: boolean;
}

@Data()
export class RuntimeMember {
    @Field({ isRequired: true })
    id!: string;

    @Field({ isRequired: true })
    name!: string;

    @Field({ isRequired: true, ...Enum(Role) })
    role!: Role;

    @Field({ isRequired: true, ...Enum(AgentStatus) })
    status!: AgentStatus;

    @Field({ isRequired: true, ...ElementDto(RuntimeMemberProject), vectorProps: { elementDataType: DataType.OBJECT } })
    projects!: RuntimeMemberProject[];
}

@Data()
export class RuntimeMembersResponse {
    @Field({ description: "Every agent of the company; the secretary works for the owner across all projects", isRequired: true, ...ElementDto(RuntimeMember), vectorProps: { elementDataType: DataType.OBJECT } })
    members!: RuntimeMember[];
}

@Data()
export class RuntimeMemberProfile extends RuntimeMember {
    @Field({ description: "Persona and working style" })
    personality?: string;

    @Field({ description: "Avatar image URL" })
    avatarUrl?: string;

    @Field({ isRequired: true, vectorProps: { elementDataType: DataType.STRING } })
    skills!: string[];
}

@Data()
export class RuntimeProjectInfo {
    @Field({ isRequired: true })
    id!: string;

    @Field({ isRequired: true })
    name!: string;

    @Field({ isRequired: true, ...Enum(ProjectStatus) })
    status!: ProjectStatus;

    @Field({ description: "The goal, sealed (the agent's runtime opens it)", ...ElementDto(Envelope) })
    goal?: Envelope;

    @Field({ ...ElementDto(RuntimeMemberRef) })
    pm?: RuntimeMemberRef;

    @Field({ isRequired: true, ...ElementDto(RuntimeMemberRef), vectorProps: { elementDataType: DataType.OBJECT } })
    engineers!: RuntimeMemberRef[];

    @Field({ description: "The owner approves each deploy", isRequired: true })
    askBeforeDeploy!: boolean;

    @Field({ description: "Where it is deployed: name, URL (sealed, the agent's runtime opens it) and whether the PM may test it", isRequired: true, ...ElementDto(ProjectEnvironmentInfo), vectorProps: { elementDataType: DataType.OBJECT } })
    environments!: ProjectEnvironmentInfo[];

    @Field({ description: "The connectors it uses, by name", isRequired: true, vectorProps: { elementDataType: DataType.STRING } })
    connectors!: string[];

    @Field({ isTimestamp: true })
    lastActivityAt?: number;
}

@Data()
export class RuntimeProjectsInfo {
    @Field({ isRequired: true, ...ElementDto(RuntimeProjectInfo), vectorProps: { elementDataType: DataType.OBJECT } })
    projects!: RuntimeProjectInfo[];
}

@Data()
export class RuntimeConnectorInfo {
    @Field({ isRequired: true })
    id!: string;

    @Field({ isRequired: true })
    name!: string;

    @Field({ isRequired: true, ...Enum(ConnectorKind) })
    kind!: ConnectorKind;

    @Field({ description: "Your access", isRequired: true, ...Enum(ConnectorAccess) })
    access!: ConnectorAccess;

    @Field({ description: "Your connection to it, if any", ...Enum(ConnectionStatus) })
    connection?: ConnectionStatus;

    @Field({ description: "Your projects that use it, by name (none: the whole company's)", isRequired: true, vectorProps: { elementDataType: DataType.STRING } })
    projects!: string[];
}

@Data()
export class RuntimeConnectorsInfo {
    @Field({ isRequired: true, ...ElementDto(RuntimeConnectorInfo), vectorProps: { elementDataType: DataType.OBJECT } })
    connectors!: RuntimeConnectorInfo[];
}
