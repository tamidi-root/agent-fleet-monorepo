import { describe, expect, it } from "vitest";

import { ChannelProvider, channelName, readChannel } from "../src";

describe("readChannel", () => {
    it("keeps only the provider's keys, trimmed", () => {
        expect(readChannel(ChannelProvider.SLACK, { workspace: " acme ", channel: " #proj ", createIfMissing: true, repository: "leftover", branch: "dev" })).toEqual({
            channelType: ChannelProvider.SLACK,
            channelConfiguration: { workspace: "acme", channel: "#proj", createIfMissing: true, inviteAgents: false },
        });
    });

    it("drops empty optional text and defaults the branch", () => {
        expect(readChannel(ChannelProvider.GITHUB, { repository: "acme/api", branch: " " }).channelConfiguration).toEqual({ repository: "acme/api", branch: "main", createIfMissing: false, requireReview: false });
        expect(readChannel(ChannelProvider.AZURE_DEVOPS, { organization: "", project: "Checkout", repository: "api", syncWorkItems: true }).channelConfiguration).toEqual({ project: "Checkout", repository: "api", syncWorkItems: true });
    });

    it("treats anything that is not an object as empty", () => {
        expect(readChannel(ChannelProvider.GOOGLE_CHAT, "nope").channelConfiguration).toEqual({ spaceName: "", createIfMissing: false, inviteAgents: false });
        expect(readChannel(ChannelProvider.GOOGLE_CHAT, null).channelConfiguration.spaceName).toBe("");
    });

    it("names the channel by provider", () => {
        expect(channelName(readChannel(ChannelProvider.SLACK, { channel: "#proj" }))).toBe("#proj");
        expect(channelName(readChannel(ChannelProvider.GOOGLE_CHAT, { spaceName: "Proj eng" }))).toBe("Proj eng");
        expect(channelName(readChannel(ChannelProvider.GITHUB, { repository: "acme/api" }))).toBe("acme/api");
        expect(channelName(readChannel(ChannelProvider.AZURE_DEVOPS, { repository: "api" }))).toBe("api");
    });
});
