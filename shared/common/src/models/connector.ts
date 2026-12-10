import { AbstractModel, Column, DataType, Enum, FK, Index, Model } from "@clairejs/core";

import { ConnectionStatus, ConnectorAccess, ConnectorAuth, ConnectorKind, ConnectorRequestKind, ConnectorRequestStatus, ConnectorStatus, SignInState } from "../connector";
import type { Envelope } from "../crypto/envelope";
import { Agent } from "./agent";
import { Project } from "./project";
import { Tenant } from "./tenant";

//-- What the company approved its agents to use outside the platform (design/connectors-plan.md §3). Who may use it is
//-- in the clear (the platform enforces it); its details and any shared credential are sealed.
@Model()
@Index([["tenantId", 1], ["status", 1]])
@Index([["ref", 1]], { unique: true })
export class Connector extends AbstractModel {
    @Column({ isRequired: true, ...FK({ model: Tenant }) })
    tenantId!: string;

    @Column({ description: "Random id chosen in the browser; the sealed parts' contexts are bound to it", isRequired: true, textLength: 32 })
    ref!: string;

    @Column({ isRequired: true, textLength: 64 })
    name!: string;

    @Column({ isRequired: true, ...Enum(ConnectorKind) })
    kind!: ConnectorKind;

    @Column({ description: "The catalog entry it was made from", isRequired: true, textLength: 64 })
    catalogId!: string;

    @Column({ isRequired: true, ...Enum(ConnectorAuth) })
    auth!: ConnectorAuth;

    @Column({ isRequired: true, ...Enum(ConnectorStatus) })
    status!: ConnectorStatus;

    @Column({ isRequired: true, ...Enum(ConnectorAccess) })
    secretaryAccess!: ConnectorAccess;

    @Column({ isRequired: true, ...Enum(ConnectorAccess) })
    pmAccess!: ConnectorAccess;

    @Column({ isRequired: true, ...Enum(ConnectorAccess) })
    engineerAccess!: ConnectorAccess;

    @Column({ description: "The catalog fields (URL, workspace…), sealed; unset for one made from a project channel until the owner completes it", dataType: DataType.OBJECT })
    details?: Envelope;

    @Column({ description: "The shared access token (ConnectorSecret), sealed by the secretary for the tenant key, itself and the agents allowed; context contentContext.connector(tenant, ref, \"secret\")", dataType: DataType.OBJECT })
    secret?: Envelope;

    @Column({ description: "The sign-in client (ConnectorClient), sealed for the tenant key and the secretary; context contentContext.connector(tenant, ref, \"client\")", dataType: DataType.OBJECT })
    client?: Envelope;

    @Column({ description: "The refresh token (ConnectorRefresh), sealed for the tenant key and the secretary only; context contentContext.connector(tenant, ref, \"refresh\")", dataType: DataType.OBJECT })
    refresh?: Envelope;

    @Column({ isRequired: true, ...Enum(SignInState) })
    signInState!: SignInState;

    @Column({ description: "Grows with every token the secretary saves: a save names the version it replaces", isRequired: true })
    tokenVersion!: number;

    @Column({ description: "When the access token expires (in the clear: the secretary refreshes at three quarters of its lifetime)", isTimestamp: true })
    tokenExpiresAt?: number;

    @Column({ description: "When the access token was issued", isTimestamp: true })
    tokenIssuedAt?: number;

    @Column({ description: "When the tenant owner last signed in (a sign-in that lapses: by when to sign in again)", isTimestamp: true })
    signedInAt?: number;
}

//-- Work the console asks of the secretary for a connector (docs/connector-sign-in-plan.md §2, §4): register a sign-in
//-- client, exchange a sign-in code, list a picker's items. The input is sealed for the secretary, the output for the
//-- tenant key; the platform reads neither.
@Model()
@Index([["tenantId", 1], ["status", 1]])
@Index([["connectorId", 1]])
export class ConnectorRequest extends AbstractModel {
    @Column({ isRequired: true, ...FK({ model: Tenant }) })
    tenantId!: string;

    @Column({ isRequired: true, ...FK({ model: Connector }) })
    connectorId!: string;

    @Column({ description: "Random id chosen in the browser; the input and output contexts are bound to it", isRequired: true, textLength: 32 })
    requestRef!: string;

    @Column({ isRequired: true, ...Enum(ConnectorRequestKind) })
    kind!: ConnectorRequestKind;

    @Column({ isRequired: true, ...Enum(ConnectorRequestStatus) })
    status!: ConnectorRequestStatus;

    @Column({ description: "LIST: the picker's key", textLength: 64 })
    pickerKey?: string;

    @Column({ description: "Sealed for the tenant key and the secretary; context contentContext.connectorRequest(tenant, ref, requestRef, \"input\")", dataType: DataType.OBJECT })
    input?: Envelope;

    @Column({ description: "Sealed by the secretary for the tenant key; context contentContext.connectorRequest(tenant, ref, requestRef, \"output\")", dataType: DataType.OBJECT })
    output?: Envelope;

    @Column({ description: "Why it failed (what the provider said, short; never a token)", textLength: 500 })
    error?: string;

    @Column({ description: "Not taken by then: dropped (a sign-in code expires within minutes)", isRequired: true, isTimestamp: true })
    expiresAt!: number;
}

//-- A connector a project uses, with the project's own settings (ConnectorProjectSettings: its picks, notes), sealed
@Model()
@Index([["projectId", 1]])
@Index([["connectorId", 1]])
export class ProjectConnector extends AbstractModel {
    @Column({ isRequired: true, ...FK({ model: Tenant }) })
    tenantId!: string;

    @Column({ isRequired: true, ...FK({ model: Project }) })
    projectId!: string;

    @Column({ isRequired: true, ...FK({ model: Connector }) })
    connectorId!: string;

    @Column({ dataType: DataType.OBJECT })
    settings?: Envelope;

    @Column({ description: "Settings moved from a project channel: sealed under the channel's context" })
    legacyChannel?: boolean;
}

//-- Whether an agent is connected to a connector (reported by its runtime; for visibility, never a credential)
@Model()
@Index([["tenantId", 1], ["connectorId", 1]])
@Index([["agentId", 1], ["connectorId", 1]], { unique: true })
export class AgentConnection extends AbstractModel {
    @Column({ isRequired: true, ...FK({ model: Tenant }) })
    tenantId!: string;

    @Column({ isRequired: true, ...FK({ model: Agent }) })
    agentId!: string;

    @Column({ isRequired: true, ...FK({ model: Connector }) })
    connectorId!: string;

    @Column({ isRequired: true, ...Enum(ConnectionStatus) })
    status!: ConnectionStatus;

    @Column({ isTimestamp: true })
    connectedAt?: number;

    @Column({ isTimestamp: true })
    lastUsedAt?: number;

    @Column({ description: "Why it failed (a category, never content)", textLength: 64 })
    error?: string;
}
