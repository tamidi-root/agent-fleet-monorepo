//-- The providers of the old project channels. A project's settings for a connector moved from a channel stay sealed
//-- under the channel's context (contentContext.channel) until saved again; nothing reads the channels' own fields.

export enum ChannelProvider {
    GOOGLE_CHAT = "GOOGLE_CHAT",
    GITHUB = "GITHUB",
    AZURE_DEVOPS = "AZURE_DEVOPS",
}
