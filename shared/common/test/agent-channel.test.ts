import { describe, expect, it } from "vitest";

import { AgentChannelProvider, checkChannelAccess, checkChannelSecret, MAX_ACCESS_IDS, slackManifest } from "../src";

describe("checkChannelSecret", () => {
    it("takes a Slack bot token and app-level token", () => {
        expect(checkChannelSecret(AgentChannelProvider.SLACK, { botToken: " xoxb-1-2-abc ", appToken: "xapp-1-A1-2-def", extra: "dropped" })).toEqual({ secret: { botToken: "xoxb-1-2-abc", appToken: "xapp-1-A1-2-def" } });
        expect(checkChannelSecret(AgentChannelProvider.SLACK, { botToken: "xoxp-1-2", appToken: "xapp-1" })).toEqual({ field: "botToken" });
        expect(checkChannelSecret(AgentChannelProvider.SLACK, { botToken: "xoxb-1-2", appToken: "xoxb-1" })).toEqual({ field: "appToken" });
    });

    it("takes a Lark app on Lark's or Feishu's domain", () => {
        const app = { appId: "cli_a1b2c3", appSecret: "abcdefghijklmnopqrstuvwxyz012345" };
        expect(checkChannelSecret(AgentChannelProvider.LARK, { ...app, domain: "https://open.feishu.cn/" })).toEqual({ secret: { ...app, domain: "https://open.feishu.cn" } });
        expect(checkChannelSecret(AgentChannelProvider.LARK, { ...app, domain: "https://evil.example" })).toEqual({ field: "domain" });
        expect(checkChannelSecret(AgentChannelProvider.LARK, { ...app, domain: "https://open.larksuite.com", appId: "x" })).toEqual({ field: "appId" });
        expect(checkChannelSecret(AgentChannelProvider.LARK, null)).toEqual({ field: "domain" });
    });
});

describe("a Telegram bot", () => {
    it("takes BotFather's token, nothing else", () => {
        const botToken = "123456789:AAH-abcdefghijklmnopqrstuvwxyz_0123";
        expect(checkChannelSecret(AgentChannelProvider.TELEGRAM, { botToken: ` ${botToken} `, extra: "dropped" })).toEqual({ secret: { botToken } });
        expect(checkChannelSecret(AgentChannelProvider.TELEGRAM, { botToken: "xoxb-1-2" })).toEqual({ field: "botToken" });
        expect(checkChannelSecret(AgentChannelProvider.TELEGRAM, { botToken: "123456789:short" })).toEqual({ field: "botToken" });
    });

    it("says who may write to it: ids one per line or comma, duplicates dropped, empty is anyone", () => {
        expect(checkChannelAccess({ allowedUsers: "123\n456, 123\n", allowedChats: "-1001234567890" })).toEqual({ access: { allowedUsers: ["123", "456"], allowedChats: ["-1001234567890"] } });
        expect(checkChannelAccess({ allowedUsers: ["7"], allowedChats: [] })).toEqual({ access: { allowedUsers: ["7"], allowedChats: [] } });
        expect(checkChannelAccess({})).toEqual({ access: { allowedUsers: [], allowedChats: [] } });
    });

    it("refuses what isn't an id, and more than the limit", () => {
        expect(checkChannelAccess({ allowedUsers: "@alice" })).toEqual({ field: "allowedUsers" });
        expect(checkChannelAccess({ allowedUsers: "-5" })).toEqual({ field: "allowedUsers" });
        expect(checkChannelAccess({ allowedChats: "group" })).toEqual({ field: "allowedChats" });
        const many = Array.from({ length: MAX_ACCESS_IDS + 1 }, (_, i) => String(i + 1)).join("\n");
        expect(checkChannelAccess({ allowedUsers: many })).toEqual({ field: "allowedUsers" });
    });
});

describe("slackManifest", () => {
    it("names the bot as the agent and turns on Socket Mode", () => {
        const manifest = slackManifest("Steve Rogers");
        expect(manifest.display_information.name).toBe("Steve Rogers");
        expect(manifest.features.bot_user.display_name).toBe("steve-rogers");
        expect(manifest.settings.socket_mode_enabled).toBe(true);
        expect(manifest.settings.event_subscriptions.bot_events).toContain("message.im");
        expect(manifest.oauth_config.scopes.bot).toContain("users:read.email");
    });
});
