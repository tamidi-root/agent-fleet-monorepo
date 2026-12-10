//-- An agent's own chat channels (design/chat-socket-plan.md §9, §11, §13): on Slack, Lark, Telegram and Google Chat each agent is its own app with a
//-- bot, set up by the tenant owner on the agent's page. Its credentials are sealed in the browser for the tenant key
//-- and the agent; the agent's runtime opens them and listens to its bot itself.

export enum AgentChannelProvider {
    SLACK = "SLACK",
    LARK = "LARK",
    TELEGRAM = "TELEGRAM",
    GOOGLE_CHAT = "GOOGLE_CHAT",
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

export const AGENT_CHANNEL_PROVIDERS = [AgentChannelProvider.SLACK, AgentChannelProvider.LARK, AgentChannelProvider.TELEGRAM, AgentChannelProvider.GOOGLE_CHAT] as const;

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

//-- the plaintext of a Google Chat channel's secret (§13.2): the service account's JSON key, which both pulls the app's
//-- Pub/Sub subscription and acts as the Chat app, and that subscription
export interface GoogleChatChannelSecret {
    serviceAccountKey: string;
    subscription: string;
}

export type AgentChannelSecret = SlackChannelSecret | LarkChannelSecret | TelegramChannelSecret | GoogleChatChannelSecret;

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
        case AgentChannelProvider.GOOGLE_CHAT: {
            const subscription = text(record.subscription);
            const project = /^projects\/([a-z][-a-z0-9]{4,28}[a-z0-9])\/subscriptions\/[A-Za-z][\w.~+%-]{2,254}$/.exec(subscription)?.[1];
            if (!project) return { field: "subscription" };
            const key = serviceAccountKey(record.serviceAccountKey);
            if (!key || key.projectId !== project) return { field: "serviceAccountKey" };
            return { secret: { serviceAccountKey: key.json, subscription } };
        }
    }
};

//-- a pasted Google service account key: the JSON, compacted, and its project, or undefined when it isn't one
const serviceAccountKey = (value: unknown): { json: string; projectId: string } | undefined => {
    let parsed: unknown;
    try {
        parsed = JSON.parse(text(value));
    } catch {
        return undefined;
    }
    const key = fields(parsed);
    const projectId = text(key.project_id);
    if (key.type !== "service_account" || !projectId || !/^[^@\s]+@[^@\s]+\.iam\.gserviceaccount\.com$/.test(text(key.client_email))) return undefined;
    if (!text(key.private_key).includes("PRIVATE KEY")) return undefined;
    return { json: JSON.stringify(parsed), projectId };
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

//-- The Google Chat app (§13.5): Chat posts each event to a Pub/Sub topic as this account; the agent's computer pulls them
export const GOOGLE_CHAT_PUBLISHER = "chat-api-push@system.gserviceaccount.com";
export const GOOGLE_CHAT_TOPIC = "agent-chat";
export const GOOGLE_CHAT_SUBSCRIPTION = "agent-chat-pull";
export const GOOGLE_CHAT_CONFIG_URL = "https://console.cloud.google.com/apis/api/chat.googleapis.com/hangouts-chat";

//-- The Cloud Shell commands the tenant owner pastes in the agent's project: the APIs, the topic Chat may publish to, the
//-- subscription, the service account that may pull it, and its key, printed with what to paste in the console
export const googleChatSetupScript = (agentName: string) => {
    const name = agentName.replace(/[^\p{L}\p{N} ._-]+/gu, "").trim().slice(0, 60) || "Agent";
    return [
        "set -euo pipefail",
        "PROJECT=$(gcloud config get-value project)",
        "SA=agent-chat@$PROJECT.iam.gserviceaccount.com",
        "gcloud services enable chat.googleapis.com pubsub.googleapis.com",
        `gcloud pubsub topics create ${GOOGLE_CHAT_TOPIC}`,
        `gcloud pubsub topics add-iam-policy-binding ${GOOGLE_CHAT_TOPIC} \\`,
        `  --member=serviceAccount:${GOOGLE_CHAT_PUBLISHER} --role=roles/pubsub.publisher`,
        `gcloud pubsub subscriptions create ${GOOGLE_CHAT_SUBSCRIPTION} --topic=${GOOGLE_CHAT_TOPIC} \\`,
        "  --ack-deadline=60 --message-retention-duration=7d",
        `gcloud iam service-accounts create agent-chat --display-name="${name} chat"`,
        `gcloud pubsub subscriptions add-iam-policy-binding ${GOOGLE_CHAT_SUBSCRIPTION} \\`,
        "  --member=serviceAccount:$SA --role=roles/pubsub.subscriber",
        "gcloud iam service-accounts keys create /tmp/agent-chat-key.json --iam-account=$SA",
        `echo "Topic (Chat API configuration): projects/$PROJECT/topics/${GOOGLE_CHAT_TOPIC}"`,
        `echo "Subscription (paste in the console): projects/$PROJECT/subscriptions/${GOOGLE_CHAT_SUBSCRIPTION}"`,
        'echo "Key (paste in the console):"; cat /tmp/agent-chat-key.json; rm /tmp/agent-chat-key.json',
    ].join("\n");
};
