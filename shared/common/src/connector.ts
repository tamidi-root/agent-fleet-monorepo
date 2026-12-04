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
    LARK = "LARK",
    JIRA = "JIRA",
    NOTION = "NOTION",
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
    //-- several values (e.g. scopes), kept separated by spaces: the console edits and shows them as tags
    list?: boolean;
}

//-- a list field's values (separated by spaces or commas)
export const listValues = (value: string | undefined): string[] => (value || "").split(/[\s,]+/).filter(Boolean);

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
    //-- a server the agents run themselves gets the shared credential in this environment variable (e.g. NOTION_TOKEN)
    secretEnv?: string;
    //-- kept for connectors made before it left the add form (they still work)
    retired?: boolean;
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
//-- Atlassian's Rovo MCP server: an API token works once the organization's admin allows it
const ATLASSIAN_MCP_URL = "https://mcp.atlassian.com/v1/mcp";
const LARK_DOMAIN = "https://open.larksuite.com";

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
    { id: "slack", kind: ConnectorKind.SLACK, guidance: "A Slack workspace, through Slack's own MCP server. Each agent uses its own Slack account (accept the invitation in your mailbox) and connects with connect_connector using its own Slack user token from the workspace's Slack app; a project that uses it may name its channel (in your project's details). A connection is proven by one read call through it, e.g. searching a channel. Read and search through it, but write with slack_post and react with slack_react (they post as you, without the 'Sent using' line Slack's server adds). Once connected, direct messages to you, mentions of you and replies in threads you're in reach you within about a minute (the computer you run on reads Slack for you), and you answer in the thread.", serverUrl: SLACK_MCP_URL, fields: [{ key: "workspace", required: true, kind: "url", pattern: /^https:\/\/(?!app\.)[a-z0-9][a-z0-9-]*\.(enterprise\.)?slack\.com\/?$/i }, { key: "url", required: false, kind: "url", default: SLACK_MCP_URL }], access: access(READ_WRITE, READ_WRITE, READ_WRITE), scope: ConnectorScope.COMPANY, auth: ConnectorAuth.PER_AGENT },
    {
        id: "lark",
        kind: ConnectorKind.LARK,
        guidance:
            "A Lark (or Feishu) organization, through Lark's own MCP server, which you run yourself. Each agent uses its own Lark account (accept the invitation in your mailbox). First sign in to Lark as yourself with lark_sign_in: it gives you a link to open in your own browser, on your computer. That link is the only way to sign in: never write a Lark authorize URL yourself, never change its redirect, and never ask for another redirect URL. Its redirect, http://localhost:3000/callback, is the one the company's app lists, and only your computer answers it (so the owner's browser can't finish it for you). Never use lark-mcp's own login or its localhost links. The app's permissions (scopes) are set by the owner in Lark's Developer Console; you can't change them. The connector's scopes, when the owner listed them, are the ones the app has enabled: lark_sign_in asks for them for you (with offline_access among them you stay signed in; without it a sign-in lasts about 2 hours). Never ask for a scope that isn't listed: Lark refuses the whole sign-in. Then connect with connect_connector and the command `npx -y @larksuiteoapi/lark-mcp mcp -a <its appId> -d <its larkDomain> --token-mode user_access_token` (the organization's app secret and your sign-in are given to it for you). A connection is proven by one read call through it, e.g. listing your chats. To write in Lark (a chat, a group, a reply), always use lark_post: lark-mcp's tools can't send as you. Lark and Slack are separate: a Lark group (e.g. one the owner names) is never a Slack channel, so never look for it in Slack. Once you're signed in and connected, direct messages to you, mentions of you and replies in threads you're in reach you within about a minute (the computer you run on reads Lark for you), and you answer there. If Lark later says your user access token is invalid or expired, sign in again with lark_sign_in.",
        fields: [
            { key: "larkDomain", required: true, kind: "url", pattern: /^https:\/\/open\.(larksuite\.com|feishu\.cn)\/?$/i, default: LARK_DOMAIN },
            { key: "appId", required: true, kind: "text", pattern: /^cli_[a-z0-9]+$/i },
            //-- the user scopes the app has enabled: every agent's sign-in asks for these (offline_access keeps it signed in)
            { key: "scopes", required: false, kind: "text", list: true, pattern: /^[a-z0-9_.:-]+(?:[\s,]+[a-z0-9_.:-]+)*$/i },
        ],
        access: access(READ_WRITE, READ_WRITE, READ_WRITE),
        scope: ConnectorScope.COMPANY,
        auth: ConnectorAuth.SHARED,
        secretEnv: "APP_SECRET",
    },
    {
        id: "jira",
        kind: ConnectorKind.JIRA,
        guidance:
            "A Jira (Atlassian) site, through Atlassian's MCP server. Each agent uses its own Atlassian account (accept the invitation in your mailbox) and creates its own API token at id.atlassian.com (Security, API tokens). Connect with connect_connector: the credential is `Basic ` followed by base64 of `<your email>:<your token>`. If Atlassian refuses API tokens, the site's admin hasn't allowed them yet: tell the owner. A connection is proven by one read call through it, e.g. the tool that says who you are.",
        serverUrl: ATLASSIAN_MCP_URL,
        fields: [
            { key: "site", required: true, kind: "url", pattern: /^https:\/\/[a-z0-9][a-z0-9-]*\.atlassian\.net\/?$/i },
            { key: "url", required: false, kind: "url", default: ATLASSIAN_MCP_URL },
        ],
        access: access(READ, READ_WRITE, READ_WRITE),
        scope: ConnectorScope.PROJECTS,
        auth: ConnectorAuth.PER_AGENT,
    },
    {
        id: "notion",
        kind: ConnectorKind.NOTION,
        guidance:
            "A Notion workspace, through Notion's MCP server, which you run yourself. The company shares one integration token for it (it is given to the server for you): connect with connect_connector and the command `npx -y @notionhq/notion-mcp-server`. You see the pages the company shared with its integration. A connection is proven by one read call through it, e.g. a search.",
        fields: [{ key: "notes", required: false, kind: "text" }],
        access: access(READ_WRITE, READ_WRITE, READ_WRITE),
        scope: ConnectorScope.COMPANY,
        auth: ConnectorAuth.SHARED,
        secretEnv: "NOTION_TOKEN",
    },
    { id: "google-chat", kind: ConnectorKind.GOOGLE_CHAT, guidance: "A Google Chat. Each agent uses its own Google Workspace account; a project that uses it may name its space.", fields: [{ key: "domain", required: true, kind: "text" }], access: access(READ_WRITE, READ_WRITE, READ_WRITE), scope: ConnectorScope.COMPANY, auth: ConnectorAuth.PER_AGENT, retired: true },
    { id: "github", kind: ConnectorKind.GITHUB, guidance: "A GitHub organization, through its MCP server. Each agent connects with its own GitHub account's token; a project that uses it names its repository.", fields: [{ key: "organization", required: true, kind: "text" }, { key: "url", required: false, kind: "url" }], access: access(NONE, READ, READ_WRITE), scope: ConnectorScope.PROJECTS, auth: ConnectorAuth.PER_AGENT },
    { id: "azure-devops", kind: ConnectorKind.AZURE_DEVOPS, guidance: "An Azure DevOps organization, through its MCP server. Each agent connects with its own account's token; a project that uses it names its repository.", fields: [{ key: "organization", required: true, kind: "url" }, { key: "url", required: false, kind: "url" }], access: access(NONE, READ, READ_WRITE), scope: ConnectorScope.PROJECTS, auth: ConnectorAuth.PER_AGENT },
];

export const catalogEntry = (id: string) => CONNECTOR_CATALOG.find((entry) => entry.id === id);
//-- what the add form offers, in its order
export const CONNECTOR_CHOICES = ["mcp-remote", "slack", "lark", "jira", "notion", "github", "azure-devops"].flatMap((id) => CONNECTOR_CATALOG.filter((entry) => entry.id === id && !entry.retired));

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
