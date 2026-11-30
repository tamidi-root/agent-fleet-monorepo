//-- A project channel is a provider plus that provider's configuration. The configuration is confidential
//-- (repository, channel and workspace names): one JSON object, stored as a single envelope written in the owner's
//-- browser (design/encryption-plan.md §3); code reads it, once decrypted, by switching on the provider.

export enum ChannelProvider {
    SLACK = "SLACK",
    GOOGLE_CHAT = "GOOGLE_CHAT",
    GITHUB = "GITHUB",
    AZURE_DEVOPS = "AZURE_DEVOPS",
}

export interface SlackChannelConfiguration {
    workspace?: string;
    channel: string;
    createIfMissing: boolean;
    inviteAgents: boolean;
}

export interface GoogleChatChannelConfiguration {
    spaceName: string;
    spaceLink?: string;
    createIfMissing: boolean;
    inviteAgents: boolean;
}

export interface GitHubChannelConfiguration {
    repository: string;
    branch: string;
    createIfMissing: boolean;
    requireReview: boolean;
}

export interface AzureDevOpsChannelConfiguration {
    organization?: string;
    project?: string;
    repository: string;
    syncWorkItems: boolean;
}

export type ChannelSettings =
    | { channelType: ChannelProvider.SLACK; channelConfiguration: SlackChannelConfiguration }
    | { channelType: ChannelProvider.GOOGLE_CHAT; channelConfiguration: GoogleChatChannelConfiguration }
    | { channelType: ChannelProvider.GITHUB; channelConfiguration: GitHubChannelConfiguration }
    | { channelType: ChannelProvider.AZURE_DEVOPS; channelConfiguration: AzureDevOpsChannelConfiguration };

export type ChannelConfiguration = ChannelSettings["channelConfiguration"];

export const DEFAULT_BRANCH = "main";

const fields = (value: unknown): Record<string, unknown> => (value && typeof value === "object" && !Array.isArray(value) ? Object.fromEntries(Object.entries(value)) : {});
//-- the old column lengths: the platform can't check an envelope, so the browser does
const text = (value: unknown, max = 256) => (typeof value === "string" ? value.trim().slice(0, max) : "");
const flag = (value: unknown) => value === true;

//-- Reads a stored or submitted configuration for its provider: trims text, keeps only that provider's keys,
//-- fills defaults. The one place that knows each provider's shape.
export const readChannel = (channelType: ChannelProvider, configuration: unknown): ChannelSettings => {
    const config = fields(configuration);
    const workspace = text(config.workspace, 512);
    const spaceLink = text(config.spaceLink, 512);
    const organization = text(config.organization, 512);
    const project = text(config.project);

    switch (channelType) {
        case ChannelProvider.SLACK:
            return {
                channelType,
                channelConfiguration: { ...(workspace ? { workspace } : {}), channel: text(config.channel), createIfMissing: flag(config.createIfMissing), inviteAgents: flag(config.inviteAgents) },
            };
        case ChannelProvider.GOOGLE_CHAT:
            return {
                channelType,
                channelConfiguration: { spaceName: text(config.spaceName), ...(spaceLink ? { spaceLink } : {}), createIfMissing: flag(config.createIfMissing), inviteAgents: flag(config.inviteAgents) },
            };
        case ChannelProvider.GITHUB:
            return {
                channelType,
                channelConfiguration: { repository: text(config.repository), branch: text(config.branch, 128) || DEFAULT_BRANCH, createIfMissing: flag(config.createIfMissing), requireReview: flag(config.requireReview) },
            };
        case ChannelProvider.AZURE_DEVOPS:
            return {
                channelType,
                channelConfiguration: { ...(organization ? { organization } : {}), ...(project ? { project } : {}), repository: text(config.repository), syncWorkItems: flag(config.syncWorkItems) },
            };
    }
};

//-- The channel's own name: Slack channel, Google Chat space, or repository.
export const channelName = (settings: ChannelSettings) => {
    switch (settings.channelType) {
        case ChannelProvider.SLACK:
            return settings.channelConfiguration.channel;
        case ChannelProvider.GOOGLE_CHAT:
            return settings.channelConfiguration.spaceName;
        case ChannelProvider.GITHUB:
        case ChannelProvider.AZURE_DEVOPS:
            return settings.channelConfiguration.repository;
    }
};
