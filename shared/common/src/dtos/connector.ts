import { Data, DataType, ElementDto, Enum, Field } from "@clairejs/core";

import { ConnectionStatus, ConnectorAccess, ConnectorAuth, ConnectorKind, ConnectorRequestKind, ConnectorRequestStatus, ConnectorStatus, type DeniedArgs, type LocalServerSpec, type PickerSpec, type SignInSpec, SignInState } from "../connector";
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

    @Field({ description: "Signed in: the secretary holds a token", isRequired: true })
    hasSecret!: boolean;

    @Field({ description: "When the tenant owner last signed in", isTimestamp: true })
    signedInAt?: number;

    @Field({ isRequired: true, ...Enum(SignInState) })
    signInState!: SignInState;

    @Field({ isTimestamp: true })
    tokenExpiresAt?: number;

    @Field({ description: "The sign-in client (ConnectorClient), for signing in again; context contentContext.connector(tenant, ref, \"client\")", ...ElementDto(Envelope) })
    client?: Envelope;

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

}

@Data()
export class UpdateConnectorBody {
    @Field({ textLength: 64 })
    name?: string;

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

    @Field({ isRequired: true, ...Enum(ConnectorAuth) })
    auth!: ConnectorAuth;

    @Field({ description: "This agent's access (its role's)", isRequired: true, ...Enum(ConnectorAccess) })
    access!: ConnectorAccess;

    @Field({ ...ElementDto(Envelope) })
    details?: Envelope;

    @Field({ description: "The shared access token (ConnectorSecret)", ...ElementDto(Envelope) })
    secret?: Envelope;

    @Field({ isRequired: true, ...Enum(SignInState) })
    signInState!: SignInState;

    @Field({ isRequired: true })
    tokenVersion!: number;

    @Field({ isTimestamp: true })
    tokenExpiresAt?: number;

    @Field({ isTimestamp: true })
    tokenIssuedAt?: number;

    @Field({ description: "This agent keeps the connector's token (the secretary): it exchanges, refreshes and lists, whatever its own access" })
    keeper?: boolean;

    @Field({ description: "For the keeper: the sign-in client (ConnectorClient)", ...ElementDto(Envelope) })
    client?: Envelope;

    @Field({ description: "For the keeper: the refresh token (ConnectorRefresh)", ...ElementDto(Envelope) })
    refresh?: Envelope;

    @Field({ description: "For the keeper: the agents to seal the access token for (those allowed to use it now)", vectorProps: { elementDataType: DataType.STRING } })
    readers?: string[];

    @Field({ description: "The catalog's sign-in (SignInSpec), for the keeper", dataType: DataType.OBJECT })
    signIn?: SignInSpec;

    @Field({ description: "The catalog's pickers (PickerSpec[]): what a project picks, how it is listed and checked", vectorProps: { elementDataType: DataType.OBJECT } })
    pickers?: PickerSpec[];

    @Field({ description: "The catalog's refused tools and arguments (DeniedArgs)", dataType: DataType.OBJECT })
    deniedArgs?: DeniedArgs;

    @Field({ description: "This agent's projects that use it, with their settings", isRequired: true, ...ElementDto(RuntimeConnectorProject), vectorProps: { elementDataType: DataType.OBJECT } })
    projects!: RuntimeConnectorProject[];

    @Field({ ...Enum(ConnectionStatus) })
    connection?: ConnectionStatus;

    @Field({ description: "What it is and how to connect and prove it (the catalog's, for agents)" })
    guidance?: string;

    @Field({ description: "The provider's hosted MCP server (the catalog's; {key} filled from the details by the runtime)" })
    serverUrl?: string;

    @Field({ description: "Headers sent to the hosted server besides the token (the catalog's)", dataType: DataType.OBJECT })
    serverHeaders?: Record<string, string>;

    @Field({ description: "Or the MCP server the runtime starts on the agent's computer (the catalog's LocalServerSpec)", dataType: DataType.OBJECT })
    local?: LocalServerSpec;

    @Field({ description: "The host's skills a PM gets on the projects that use it (the catalog's)", vectorProps: { elementDataType: DataType.STRING } })
    skills?: string[];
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

//-- what the console asks of the secretary (docs/connector-sign-in-plan.md §2, §4)
@Data()
export class CreateConnectorRequestBody {
    @Field({ isRequired: true, ...Enum(ConnectorRequestKind) })
    kind!: ConnectorRequestKind;

    @Field({ description: "LIST: the picker's key", textLength: 64 })
    pickerKey?: string;

    @Field({ description: "Sealed for the tenant key and the secretary (RegisterClientInput, ExchangeCodeInput); context contentContext.connectorRequest(tenant, ref, requestRef, \"input\")", ...ElementDto(Envelope) })
    input?: Envelope;

    @Field({ description: "The id the input was sealed under (the browser chooses it, 16–32 base64url characters)", isRequired: true, textLength: 32 })
    requestRef!: string;
}

@Data()
export class ConnectorRequestInfo {
    @Field({ isRequired: true })
    id!: string;

    @Field({ isRequired: true })
    requestRef!: string;

    @Field({ isRequired: true })
    connectorId!: string;

    @Field({ isRequired: true, ...Enum(ConnectorRequestKind) })
    kind!: ConnectorRequestKind;

    @Field({ isRequired: true, ...Enum(ConnectorRequestStatus) })
    status!: ConnectorRequestStatus;

    @Field({})
    pickerKey?: string;

    @Field({ description: "Sealed by the secretary for the tenant key (RegisterClientOutput, ListPickerOutput)", ...ElementDto(Envelope) })
    output?: Envelope;

    @Field({})
    error?: string;
}

//-- what the secretary has to do
@Data()
export class RuntimeConnectorRequest {
    @Field({ isRequired: true })
    id!: string;

    @Field({ isRequired: true })
    requestRef!: string;

    @Field({ isRequired: true })
    connectorId!: string;

    @Field({ isRequired: true })
    connectorRef!: string;

    @Field({ isRequired: true, ...Enum(ConnectorRequestKind) })
    kind!: ConnectorRequestKind;

    @Field({})
    pickerKey?: string;

    @Field({ ...ElementDto(Envelope) })
    input?: Envelope;
}

@Data()
export class RuntimeConnectorRequestsResponse {
    @Field({ isRequired: true, ...ElementDto(RuntimeConnectorRequest), vectorProps: { elementDataType: DataType.OBJECT } })
    requests!: RuntimeConnectorRequest[];
}

@Data()
export class FinishConnectorRequestBody {
    @Field({ isRequired: true, ...Enum(ConnectorRequestStatus) })
    status!: ConnectorRequestStatus;

    @Field({ ...ElementDto(Envelope) })
    output?: Envelope;

    @Field({ textLength: 500 })
    error?: string;
}

//-- the secretary saves a connector's tokens (after an exchange or a refresh)
@Data()
export class SaveConnectorTokenBody {
    @Field({ description: "The tokenVersion this replaces: refused (409) when it isn't the current one", isRequired: true })
    version!: number;

    @Field({ description: "The access token (ConnectorSecret), for the tenant key, the secretary and the readers", isRequired: true, ...ElementDto(Envelope) })
    secret!: Envelope;

    @Field({ description: "The refresh token (ConnectorRefresh), for the tenant key and the secretary; unset: keep the one there", ...ElementDto(Envelope) })
    refresh?: Envelope;

    @Field({ description: "A client the secretary registered (dynamic)", ...ElementDto(Envelope) })
    client?: Envelope;

    @Field({ isTimestamp: true })
    expiresAt?: number;

    @Field({ isTimestamp: true })
    issuedAt?: number;

    @Field({ description: "A new sign-in of the tenant owner's (an exchange), not a refresh" })
    signedIn?: boolean;
}

@Data()
export class SaveConnectorTokenResponse {
    @Field({ isRequired: true })
    version!: number;
}

//-- the secretary marks a connector's sign-in as lost (or its client registered)
@Data()
export class ConnectorSignInStateBody {
    @Field({ isRequired: true, ...Enum(SignInState) })
    state!: SignInState;

    @Field({ description: "A client the secretary registered (dynamic), kept while the tenant owner signs in", ...ElementDto(Envelope) })
    client?: Envelope;
}
