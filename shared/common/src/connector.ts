import { ChannelProvider } from "./project-channel";
import { Role } from "./roles";

//-- Connectors (design/connectors-plan.md): what the company approved its agents to use outside the platform. A
//-- connector is data: the agent runtime has no code per integration; how a tool is used is guidance (skills).

export enum ConnectorKind {
    MCP = "MCP",
    SLACK = "SLACK",
    GOOGLE_CHAT = "GOOGLE_CHAT",
    GITHUB = "GITHUB",
    AZURE_DEVOPS = "AZURE_DEVOPS",
}

export enum ConnectorAuth {
    PER_AGENT = "PER_AGENT", //-- each agent its own account and credential (kept on its computer)
    SHARED = "SHARED", //-- one company credential, a sealed secret card for the agents allowed
}

export enum ConnectorScope {
    PROJECTS = "PROJECTS", //-- only on the projects it is assigned to
    COMPANY = "COMPANY", //-- every agent whose role is allowed
}

export enum ConnectorStatus {
    ACTIVE = "ACTIVE",
    PAUSED = "PAUSED",
    REMOVED = "REMOVED",
}

export enum ConnectorAccess {
    NONE = "NONE",
    READ = "READ",
    READ_WRITE = "READ_WRITE",
}

export enum ConnectionStatus {
    PENDING = "PENDING",
    CONNECTED = "CONNECTED",
    FAILED = "FAILED",
    REVOKED = "REVOKED",
}

export const CONNECTOR_ROLES = [Role.SECRETARY, Role.PROJECT_MANAGER, Role.ENGINEER] as const;
export type ConnectorAccessMap = Record<(typeof CONNECTOR_ROLES)[number], ConnectorAccess>;

//-- a field the owner fills in for a connector (sealed with its details)
export interface ConnectorField {
    key: string;
    required: boolean;
    kind: "url" | "text";
    //-- what a valid value looks like, beyond its kind (checked in the browser: details are sealed there)
    pattern?: RegExp;
    //-- prefilled in the add form (e.g. the provider's own MCP server); the owner may change it
    default?: string;
}

export interface CatalogEntry {
    id: string;
    kind: ConnectorKind;
    //-- for the agents (English, like skills): what it is, what connecting takes, what proves a connection
    guidance: string;
    //-- the provider's own MCP server, the same for every company: used when the connector names none
    serverUrl?: string;
    fields: ConnectorField[];
    access: ConnectorAccessMap;
    scope: ConnectorScope;
    auth: ConnectorAuth;
    //-- the company's app also listens (Slack's Socket Mode): its app-level token is the connector's secret, whatever the auth
    listener?: boolean;
}

const access = (secretary: ConnectorAccess, pm: ConnectorAccess, engineer: ConnectorAccess): ConnectorAccessMap => ({
    [Role.SECRETARY]: secretary,
    [Role.PROJECT_MANAGER]: pm,
    [Role.ENGINEER]: engineer,
});
const { NONE, READ, READ_WRITE } = ConnectorAccess;

//-- The catalog: presets for the add form and defaults. Data, not code paths: a new kind of tool with an MCP server
//-- needs no entry at all (the generic MCP entry covers it). The owner declares what to use and how to reach it; each
//-- agent installs and connects by itself.
//-- Slack's own MCP server (docs.slack.dev/ai/slack-mcp-server): user tokens of an internal or Marketplace app
const SLACK_MCP_URL = "https://mcp.slack.com/mcp";

export const CONNECTOR_CATALOG: CatalogEntry[] = [
    {
        id: "mcp-remote",
        kind: ConnectorKind.MCP,
        guidance:
            "An MCP server for a tool the company uses. Connect yourself with connect_connector: either to its server URL (with your own account's token, unless the company shares one), or to the server installed in your own environment (its command). Get an account by signing up or accepting the invitation in your mailbox. A connection is proven by one read call through it, e.g. the tool that says who you are or lists what you can see.",
        fields: [
            { key: "url", required: false, kind: "url" },
            { key: "notes", required: false, kind: "text" },
        ],
        access: access(READ, READ, READ_WRITE),
        scope: ConnectorScope.PROJECTS,
        auth: ConnectorAuth.PER_AGENT,
    },
    { id: "slack", kind: ConnectorKind.SLACK, guidance: "The company's Slack workspace, through Slack's own MCP server. Each agent uses its own Slack account (accept the invitation in your mailbox) and connects with connect_connector using its own Slack user token from the company's Slack app; each project has its channel. A connection is proven by one read call through it, e.g. searching a channel. Once connected, direct messages to you, mentions of you and replies in threads you posted in reach you, and you answer in the thread.", listener: true, serverUrl: SLACK_MCP_URL, fields: [{ key: "workspace", required: true, kind: "url", pattern: /^https:\/\/(?!app\.)[a-z0-9][a-z0-9-]*\.(enterprise\.)?slack\.com\/?$/i }, { key: "url", required: false, kind: "url", default: SLACK_MCP_URL }], access: access(READ_WRITE, READ_WRITE, READ_WRITE), scope: ConnectorScope.COMPANY, auth: ConnectorAuth.PER_AGENT },
    { id: "google-chat", kind: ConnectorKind.GOOGLE_CHAT, guidance: "The company's Google Chat. Each agent uses its own Google Workspace account; each project has its space.", fields: [{ key: "domain", required: true, kind: "text" }], access: access(READ_WRITE, READ_WRITE, READ_WRITE), scope: ConnectorScope.COMPANY, auth: ConnectorAuth.PER_AGENT },
    { id: "github", kind: ConnectorKind.GITHUB, guidance: "The company's GitHub organization, through its MCP server. Each agent connects with its own GitHub account's token; each project has its repository.", fields: [{ key: "organization", required: true, kind: "text" }, { key: "url", required: false, kind: "url" }], access: access(NONE, READ, READ_WRITE), scope: ConnectorScope.PROJECTS, auth: ConnectorAuth.PER_AGENT },
    { id: "azure-devops", kind: ConnectorKind.AZURE_DEVOPS, guidance: "The company's Azure DevOps organization, through its MCP server. Each agent connects with its own account's token; each project has its repository.", fields: [{ key: "organization", required: true, kind: "url" }, { key: "url", required: false, kind: "url" }], access: access(NONE, READ, READ_WRITE), scope: ConnectorScope.PROJECTS, auth: ConnectorAuth.PER_AGENT },
];

export const catalogEntry = (id: string) => CONNECTOR_CATALOG.find((entry) => entry.id === id);

//-- the channel kinds a project configures with its own channel, space or repository (today's channel settings)
export const CHANNEL_KINDS: ConnectorKind[] = [ConnectorKind.SLACK, ConnectorKind.GOOGLE_CHAT, ConnectorKind.GITHUB, ConnectorKind.AZURE_DEVOPS];
export const channelProviderOf = (kind: ConnectorKind): ChannelProvider | undefined =>
    kind === ConnectorKind.SLACK
        ? ChannelProvider.SLACK
        : kind === ConnectorKind.GOOGLE_CHAT
          ? ChannelProvider.GOOGLE_CHAT
          : kind === ConnectorKind.GITHUB
            ? ChannelProvider.GITHUB
            : kind === ConnectorKind.AZURE_DEVOPS
              ? ChannelProvider.AZURE_DEVOPS
              : undefined;
export const connectorKindOf = (provider: ChannelProvider): ConnectorKind =>
    ({ [ChannelProvider.SLACK]: ConnectorKind.SLACK, [ChannelProvider.GOOGLE_CHAT]: ConnectorKind.GOOGLE_CHAT, [ChannelProvider.GITHUB]: ConnectorKind.GITHUB, [ChannelProvider.AZURE_DEVOPS]: ConnectorKind.AZURE_DEVOPS })[provider];

//-- the plaintext of a connector's sealed details: its catalog fields
export type ConnectorDetails = Record<string, string>;

//-- the plaintext of a shared connector credential
export interface ConnectorSecret {
    credential: string;
}

//-- the plaintext of a listening connector's secret (Slack: the app-level token that opens Socket Mode)
export interface ConnectorListenerSecret {
    appToken: string;
}

//-- Slack's app-level tokens
export const SLACK_APP_TOKEN = /^xapp-[A-Za-z0-9-]{20,}$/;

//-- the plaintext of a project's settings for an MCP connector (channel kinds use their channel configuration)
export interface McpProjectSettings {
    notes?: string;
}

const text = (value: unknown, max: number) => (typeof value === "string" ? value.trim().slice(0, max) : "");

//-- a connector's details as its catalog entry defines them, or the reason they aren't
export const checkConnectorDetails = (entry: CatalogEntry, value: unknown): { details: ConnectorDetails } | { error: string; field?: string } => {
    const record = value && typeof value === "object" && !Array.isArray(value) ? Object.fromEntries(Object.entries(value)) : {};
    const details: ConnectorDetails = {};
    for (const field of entry.fields) {
        const item = text(record[field.key], field.kind === "text" ? 2000 : 500);
        if (!item) {
            if (field.required) return { error: `${field.key} is required` };
            continue;
        }
        if (field.kind === "url" && !/^https?:\/\/[^\s]+$/.test(item)) return { error: `${field.key} must be an http(s) URL`, field: field.key };
        if (field.pattern && !field.pattern.test(item)) return { error: `${field.key} doesn't look right`, field: field.key };
        details[field.key] = item;
    }
    return { details };
};
