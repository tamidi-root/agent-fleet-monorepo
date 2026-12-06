//-- An agent's own chat channels (design/chat-socket-plan.md §9, §11): on Slack, Lark and Telegram each agent is its own app with a
//-- bot, set up by the tenant owner on the agent's page. Its credentials are sealed in the browser for the tenant key
//-- and the agent; the agent's runtime opens them and listens to its bot itself.

export enum AgentChannelProvider {
    SLACK = "SLACK",
    LARK = "LARK",
    TELEGRAM = "TELEGRAM",
}

export enum AgentChannelStatus {
    PENDING = "PENDING", //-- saved; the agent's computer hasn't connected yet
    CONNECTED = "CONNECTED",
    FAILED = "FAILED",
}

//-- which of the agent's projects a channel's messages are about: an agent on projects for different organizations
//-- has an app in each organization's workspace
export enum AgentChannelScope {
    ALL_PROJECTS = "ALL_PROJECTS",
    PROJECTS = "PROJECTS",
}

export const AGENT_CHANNEL_PROVIDERS = [AgentChannelProvider.SLACK, AgentChannelProvider.LARK, AgentChannelProvider.TELEGRAM] as const;

//-- the plaintext of a Slack channel's secret: the bot token and the app-level token (Socket Mode)
export interface SlackChannelSecret {
    botToken: string;
    appToken: string;
}

//-- the plaintext of a Lark channel's secret: the self-built app on its domain (Lark or Feishu)
export interface LarkChannelSecret {
    domain: string;
    appId: string;
    appSecret: string;
}

//-- the plaintext of a Telegram channel's secret: the bot's token from BotFather
export interface TelegramChannelSecret {
    botToken: string;
}

export type AgentChannelSecret = SlackChannelSecret | LarkChannelSecret | TelegramChannelSecret;

//-- Who may write to the bot (§11.2a), sealed beside the secret (contentContext.agentChannelAccess): Telegram user ids and
//-- group ids. An empty list means anyone; a direct chat is judged by the users list only. Allowed is not verified.
export interface AgentChannelAccess {
    allowedUsers: string[];
    allowedChats: string[];
}

export const MAX_ACCESS_IDS = 100;

export const LARK_DOMAINS = ["https://open.larksuite.com", "https://open.feishu.cn"] as const;

const text = (value: unknown) => (typeof value === "string" ? value.trim() : "");
const fields = (value: unknown): Record<string, unknown> => (value && typeof value === "object" && !Array.isArray(value) ? Object.fromEntries(Object.entries(value)) : {});

//-- a channel's secret as its provider needs it, or the field that is wrong (checked in the browser: it is sealed there)
export const checkChannelSecret = (provider: AgentChannelProvider, value: unknown): { secret: AgentChannelSecret } | { field: string } => {
    const record = fields(value);
    switch (provider) {
        case AgentChannelProvider.SLACK: {
            const botToken = text(record.botToken);
            const appToken = text(record.appToken);
            if (!/^xoxb-[\w-]+$/.test(botToken)) return { field: "botToken" };
            if (!/^xapp-[\w-]+$/.test(appToken)) return { field: "appToken" };
            return { secret: { botToken, appToken } };
        }
        case AgentChannelProvider.LARK: {
            const domain = text(record.domain).replace(/\/+$/, "");
            const appId = text(record.appId);
            const appSecret = text(record.appSecret);
            if (!LARK_DOMAINS.some((item) => item === domain)) return { field: "domain" };
            if (!/^cli_[a-z0-9]+$/i.test(appId)) return { field: "appId" };
            if (!/^\w{16,64}$/.test(appSecret)) return { field: "appSecret" };
            return { secret: { domain, appId, appSecret } };
        }
        case AgentChannelProvider.TELEGRAM: {
            const botToken = text(record.botToken);
            if (!/^\d{5,16}:[\w-]{30,}$/.test(botToken)) return { field: "botToken" };
            return { secret: { botToken } };
        }
    }
};

const ids = (value: unknown, pattern: RegExp): string[] | undefined => {
    const list = (Array.isArray(value) ? value : typeof value === "string" ? value.split(/[\s,]+/) : []).map(text).filter(Boolean);
    if (list.some((item) => !pattern.test(item))) return undefined;
    const unique = [...new Set(list)];
    return unique.length > MAX_ACCESS_IDS ? undefined : unique;
};

//-- who may write to the bot, or the field that is wrong: user ids are positive numbers, group ids may be negative (-100…)
export const checkChannelAccess = (value: unknown): { access: AgentChannelAccess } | { field: string } => {
    const record = fields(value);
    const allowedUsers = ids(record.allowedUsers, /^\d{1,15}$/);
    if (!allowedUsers) return { field: "allowedUsers" };
    const allowedChats = ids(record.allowedChats, /^-?\d{1,20}$/);
    if (!allowedChats) return { field: "allowedChats" };
    return { access: { allowedUsers, allowedChats } };
};

//-- The Slack app for one agent, as a manifest the tenant owner creates the app from: a bot named as the agent, the
//-- scopes to receive and answer messages (direct, mentions, threads it is in) and prove who wrote, Socket Mode.
export const slackManifest = (agentName: string) => {
    const name = agentName.trim().slice(0, 35) || "Agent";
    return {
        display_information: { name },
        features: {
            app_home: { home_tab_enabled: false, messages_tab_enabled: true, messages_tab_read_only_enabled: false },
            bot_user: { display_name: name.toLowerCase().replace(/[^a-z0-9._-]+/g, "-").slice(0, 80), always_online: true },
        },
        oauth_config: {
            scopes: {
                bot: [
                    "app_mentions:read",
                    "channels:history",
                    "channels:read",
                    "chat:write",
                    "files:read",
                    "files:write",
                    "groups:history",
                    "groups:read",
                    "im:history",
                    "im:read",
                    "im:write",
                    "mpim:history",
                    "mpim:read",
                    "reactions:read",
                    "reactions:write",
                    "users:read",
                    "users:read.email",
                ],
            },
        },
        settings: {
            event_subscriptions: { bot_events: ["app_mention", "message.channels", "message.groups", "message.im", "message.mpim"] },
            interactivity: { is_enabled: false },
            org_deploy_enabled: false,
            socket_mode_enabled: true,
            token_rotation_enabled: false,
        },
    };
};

//-- The Lark app's permissions (Lark has no manifest: the tenant owner adds them by hand)
export const LARK_BOT_SCOPES = [
    "im:message",
    "im:message:send_as_bot",
    "im:message.p2p_msg:readonly",
    "im:message.group_at_msg:readonly",
    "im:message.group_msg:readonly",
    "im:chat:readonly",
    "im:resource",
    "contact:user.email:readonly",
    "contact:user.base:readonly",
] as const;
export const LARK_BOT_EVENT = "im.message.receive_v1";

//-- The Telegram bot (no manifest: BotFather makes it). Privacy mode stays on: in groups it gets mentions, replies to it
//-- and commands, which is the for-me filter.
export const TELEGRAM_BOTFATHER = "https://t.me/BotFather";
