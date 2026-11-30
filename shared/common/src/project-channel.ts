//-- A project channel is a provider plus that provider's configuration. The configuration is confidential
//-- (repository, channel and workspace names): it is one JSON object so it can be stored as a single
//-- envelope encrypted to the tenant key (design/encryption-plan.md); code reads it by switching on the provider.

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
const text = (value: unknown) => (typeof value === "string" ? value.trim() : "");
const flag = (value: unknown) => value === true;

//-- Reads a stored or submitted configuration for its provider: trims text, keeps only that provider's keys,
//-- fills defaults. The one place that knows each provider's shape.
export const readChannel = (channelType: ChannelProvider, configuration: unknown): ChannelSettings => {
    const config = fields(configuration);
    const workspace = text(config.workspace);
    const spaceLink = text(config.spaceLink);
    const organization = text(config.organization);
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
                channelConfiguration: { repository: text(config.repository), branch: text(config.branch) || DEFAULT_BRANCH, createIfMissing: flag(config.createIfMissing), requireReview: flag(config.requireReview) },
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
