import { Data, DataType, ElementDto, Enum, Field } from "@clairejs/core";

import { ConnectionStatus, ConnectorAccess, ConnectorAuth, ConnectorKind, ConnectorScope, ConnectorStatus, ConnectorTransport } from "../connector";
import { Envelope } from "../crypto/envelope";

//-- Connectors in the console and for agents (design/connectors-plan.md §4).

@Data()
export class ConnectorInfo {
    @Field({ isRequired: true })
    id!: string;

    @Field({ isRequired: true })
    ref!: string;

    @Field({ isRequired: true })
    name!: string;

    @Field({ isRequired: true, ...Enum(ConnectorKind) })
    kind!: ConnectorKind;

    @Field({ isRequired: true })
    catalogId!: string;

    @Field({ ...Enum(ConnectorTransport) })
    transport?: ConnectorTransport;

    @Field({ isRequired: true, ...Enum(ConnectorScope) })
    scope!: ConnectorScope;

    @Field({ isRequired: true, ...Enum(ConnectorAuth) })
    auth!: ConnectorAuth;

    @Field({ isRequired: true, ...Enum(ConnectorStatus) })
    status!: ConnectorStatus;

    @Field({ isRequired: true, ...Enum(ConnectorAccess) })
    secretaryAccess!: ConnectorAccess;

    @Field({ isRequired: true, ...Enum(ConnectorAccess) })
    pmAccess!: ConnectorAccess;

    @Field({ isRequired: true, ...Enum(ConnectorAccess) })
    engineerAccess!: ConnectorAccess;

    @Field({ description: "Sealed catalog fields; context contentContext.connector(tenant, ref, \"details\")", ...ElementDto(Envelope) })
    details?: Envelope;

    @Field({ isRequired: true })
    hasSecret!: boolean;

    @Field({ description: "Projects it is assigned to", isRequired: true, vectorProps: { elementDataType: DataType.STRING } })
    projectIds!: string[];

    @Field({ description: "Agents allowed to use it now", isRequired: true })
    allowed!: number;

    @Field({ description: "Of those, connected", isRequired: true })
    connected!: number;

    @Field({ isRequired: true, isTimestamp: true })
    createdAt!: number;
}

@Data()
export class ConnectorListResponse {
    @Field({ isRequired: true, ...ElementDto(ConnectorInfo), vectorProps: { elementDataType: DataType.OBJECT } })
    connectors!: ConnectorInfo[];
}

@Data()
export class CreateConnectorBody {
    @Field({ description: "Random id, 16–32 base64url characters, chosen before sealing", isRequired: true, textLength: 32 })
    ref!: string;

    @Field({ isRequired: true, textLength: 64 })
    name!: string;

    @Field({ isRequired: true, textLength: 64 })
    catalogId!: string;

    @Field({ isRequired: true, ...Enum(ConnectorScope) })
    scope!: ConnectorScope;

    @Field({ isRequired: true, ...Enum(ConnectorAuth) })
    auth!: ConnectorAuth;

    @Field({ isRequired: true, ...Enum(ConnectorAccess) })
    secretaryAccess!: ConnectorAccess;

    @Field({ isRequired: true, ...Enum(ConnectorAccess) })
    pmAccess!: ConnectorAccess;

    @Field({ isRequired: true, ...Enum(ConnectorAccess) })
    engineerAccess!: ConnectorAccess;

    @Field({ isRequired: true, ...ElementDto(Envelope) })
    details!: Envelope;

    @Field({ description: "With auth SHARED: { credential }, sealed", ...ElementDto(Envelope) })
    secret?: Envelope;
}

@Data()
export class UpdateConnectorBody {
    @Field({ textLength: 64 })
    name?: string;

    @Field({ ...Enum(ConnectorScope) })
    scope?: ConnectorScope;

    @Field({ ...Enum(ConnectorAuth) })
    auth?: ConnectorAuth;

    @Field({ ...Enum(ConnectorAccess) })
    secretaryAccess?: ConnectorAccess;

    @Field({ ...Enum(ConnectorAccess) })
    pmAccess?: ConnectorAccess;

    @Field({ ...Enum(ConnectorAccess) })
    engineerAccess?: ConnectorAccess;

    @Field({ ...ElementDto(Envelope) })
    details?: Envelope;

    @Field({ ...ElementDto(Envelope) })
    secret?: Envelope;

    @Field({ description: "ACTIVE or PAUSED (remove with DELETE)", ...Enum(ConnectorStatus) })
    status?: ConnectorStatus;
}

@Data()
export class ConnectionInfo {
    @Field({ isRequired: true })
    agentId!: string;

    @Field({ isRequired: true })
    agentName!: string;

    @Field({ isRequired: true })
    role!: string;

    @Field({ description: "Unset: allowed, not connected yet", ...Enum(ConnectionStatus) })
    status?: ConnectionStatus;

    @Field({ isTimestamp: true })
    connectedAt?: number;

    @Field({ isTimestamp: true })
    lastUsedAt?: number;

    @Field({})
    error?: string;
}

@Data()
export class ConnectionListResponse {
    @Field({ description: "Every agent allowed now, and any other that reported a connection", isRequired: true, ...ElementDto(ConnectionInfo), vectorProps: { elementDataType: DataType.OBJECT } })
    connections!: ConnectionInfo[];
}

//-- a connector a project uses, with its settings
@Data()
export class ProjectConnectorInfo {
    @Field({ isRequired: true })
    id!: string;

    @Field({ isRequired: true })
    connectorId!: string;

    @Field({ isRequired: true })
    connectorRef!: string;

    @Field({ isRequired: true })
    name!: string;

    @Field({ isRequired: true, ...Enum(ConnectorKind) })
    kind!: ConnectorKind;

    @Field({ isRequired: true, ...Enum(ConnectorStatus) })
    status!: ConnectorStatus;

    @Field({ description: "Context contentContext.projectConnector(tenant, project, connectorRef), or .channel(…) when legacyChannel", ...ElementDto(Envelope) })
    settings?: Envelope;

    @Field({})
    legacyChannel?: boolean;
}

@Data()
export class ProjectConnectorBody {
    @Field({ isRequired: true })
    connectorId!: string;

    @Field({ ...ElementDto(Envelope) })
    settings?: Envelope;
}

@Data()
export class UpdateProjectConnectorBody {
    @Field({ ...ElementDto(Envelope) })
    settings?: Envelope;
}

//-- what an agent may use, as its runtime sees it
@Data()
export class RuntimeConnectorProject {
    @Field({ isRequired: true })
    projectId!: string;

    @Field({ ...ElementDto(Envelope) })
    settings?: Envelope;

    @Field({})
    legacyChannel?: boolean;
}

//-- a LOCAL connector's server image (from the catalog): fleet-host verifies and runs it beside the agent
@Data()
export class RuntimeConnectorImage {
    @Field({ isRequired: true })
    image!: string;

    @Field({ description: "The signed digest (sha256:…); empty only for development builds", isRequired: true })
    digest!: string;

    @Field({ description: "The port its bridge serves MCP on by default (fleet-host may give it another)", isRequired: true })
    port!: number;

    @Field({ description: "NONE, READ or READ_WRITE: the agent's work directory", isRequired: true })
    workspace!: string;

    @Field({ description: "The environment variable the agent's credential goes in, if the server takes one" })
    credentialEnv?: string;
}

@Data()
export class RuntimeConnector {
    @Field({ isRequired: true })
    id!: string;

    @Field({ isRequired: true })
    ref!: string;

    @Field({ isRequired: true })
    name!: string;

    @Field({ isRequired: true, ...Enum(ConnectorKind) })
    kind!: ConnectorKind;

    @Field({ isRequired: true })
    catalogId!: string;

    @Field({ ...Enum(ConnectorTransport) })
    transport?: ConnectorTransport;

    @Field({ isRequired: true, ...Enum(ConnectorAuth) })
    auth!: ConnectorAuth;

    @Field({ description: "This agent's access (its role's)", isRequired: true, ...Enum(ConnectorAccess) })
    access!: ConnectorAccess;

    @Field({ ...ElementDto(Envelope) })
    details?: Envelope;

    @Field({ ...ElementDto(Envelope) })
    secret?: Envelope;

    @Field({ description: "This agent's projects that use it, with their settings", isRequired: true, ...ElementDto(RuntimeConnectorProject), vectorProps: { elementDataType: DataType.OBJECT } })
    projects!: RuntimeConnectorProject[];

    @Field({ ...Enum(ConnectionStatus) })
    connection?: ConnectionStatus;

    @Field({ description: "LOCAL: the server image", ...ElementDto(RuntimeConnectorImage) })
    image?: RuntimeConnectorImage;

    @Field({ description: "What it is and how to connect and prove it (the catalog's, for agents)" })
    guidance?: string;
}

@Data()
export class RuntimeConnectorsResponse {
    @Field({ isRequired: true, ...ElementDto(RuntimeConnector), vectorProps: { elementDataType: DataType.OBJECT } })
    connectors!: RuntimeConnector[];
}

@Data()
export class ReportConnectionBody {
    @Field({ isRequired: true, ...Enum(ConnectionStatus) })
    status!: ConnectionStatus;

    @Field({ description: "A category, never content", textLength: 64 })
    error?: string;

    @Field({ description: "It was just used (updates lastUsedAt)" })
    used?: boolean;
}
