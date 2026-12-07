import {
    type AgentChannelAccess,
    type AgentChannelSecret,
    type AgentGitKeySecret,
    checkChannelAccess,
    ChannelProvider,
    channelName,
    channelProviderOf,
    type ChannelSettings,
    type ConnectorKind,
    type ConnectorPicks,
    contentContext,
    type Envelope,
    GOAL_MAX,
    knowledgeContext,
    type KnowledgeContent,
    type KnowledgeKind,
    type ProjectConnectorInfo,
    type ProjectDetail,
    type ProjectSummary,
    readChannel,
    readGoal,
    readKnowledge,
} from "common";

import { requestKeySync } from "./key-sync";
import { openContent, sealContent, unlockedTenantId } from "./keys";

//-- A project's confidential content is decrypted here, as it arrives, and sealed here before it leaves
//-- (design/encryption-plan.md §3). Pages work with these plain views. Anything that doesn't open with the company
//-- key (moved, altered, or not signed by it) is marked unreadable instead of shown.

//-- a project's settings for a connector: a channel kind's channel configuration, and what the project picked from the
//-- source with notes (ConnectorProjectSettings), kept in the same sealed object
export interface ConnectorSettings {
    channel?: ChannelSettings;
    picks?: ConnectorPicks;
    notes?: string;
}

const readPicks = (value: unknown): ConnectorPicks | undefined => {
    if (!value || typeof value !== "object" || Array.isArray(value)) return undefined;
    const picks: ConnectorPicks = {};
    for (const [key, items] of Object.entries(value)) {
        if (!Array.isArray(items)) continue;
        picks[key] = items.flatMap((item: unknown) =>
            item && typeof item === "object" && "id" in item && typeof item.id === "string" ? [{ id: item.id, name: "name" in item && typeof item.name === "string" && item.name ? item.name : item.id }] : [],
        );
    }
    return picks;
};

export interface ConnectorView extends Omit<ProjectConnectorInfo, "settings"> {
    settings?: ConnectorSettings;
    unreadable?: boolean;
}

interface GoalView {
    goal?: string;
    unreadableGoal?: boolean;
    repo?: string;
}

export type ProjectSummaryView = Omit<ProjectSummary, "goal" | "code"> & GoalView;

export type ProjectView = Omit<ProjectDetail, "goal" | "code" | "connectors"> &
    GoalView & {
        connectors: ConnectorView[];
    };

const openGoal = async (projectId: string, goal?: Envelope): Promise<Pick<GoalView, "goal" | "unreadableGoal">> => {
    if (!goal) return {};
    try {
        return { goal: readGoal(await openContent(goal, contentContext.projectGoal(unlockedTenantId(), projectId))) || undefined };
    } catch {
        return { unreadableGoal: true };
    }
};

const settingsContext = (projectId: string, item: Pick<ProjectConnectorInfo, "kind" | "connectorRef" | "legacyChannel">) => {
    const provider = channelProviderOf(item.kind);
    //-- moved from a project channel: still sealed under the channel's context until saved again
    return item.legacyChannel && provider ? contentContext.channel(unlockedTenantId(), projectId, provider) : contentContext.projectConnector(unlockedTenantId(), projectId, item.connectorRef);
};

const openConnector = async (projectId: string, item: ProjectConnectorInfo): Promise<ConnectorView> => {
    const { settings, ...rest } = item;
    if (!settings) return rest;
    try {
        const value = await openContent(settings, settingsContext(projectId, item));
        const provider = channelProviderOf(item.kind);
        const record = value && typeof value === "object" ? value : {};
        const picks = "picks" in record ? readPicks(record.picks) : undefined;
        const notes = "notes" in record && typeof record.notes === "string" && record.notes ? record.notes : undefined;
        return { ...rest, settings: { ...(provider && { channel: readChannel(provider, value) }), ...(picks && { picks }), ...(notes && { notes }) } };
    } catch {
        return { ...rest, unreadable: true };
    }
};

//-- what a project picked from a connector, by name
export const pickedNames = (item: ConnectorView) => Object.values(item.settings?.picks || {}).flatMap((items) => items.map((picked) => picked.name));

//-- what a project's connector shows in lists: the channel or repository, or what it picked, or the notes
export const connectorMeta = (item: ConnectorView) => {
    const picked = pickedNames(item).join(", ");
    const channel = item.settings?.channel;
    if (!channel) return picked || item.settings?.notes?.split("\n")[0] || "";
    const where = (() => {
        switch (channel.channelType) {
            case ChannelProvider.GOOGLE_CHAT:
                return [channel.channelConfiguration.spaceName, channel.channelConfiguration.spaceLink];
            case ChannelProvider.GITHUB:
                return [channel.channelConfiguration.repository, channel.channelConfiguration.branch];
            case ChannelProvider.AZURE_DEVOPS:
                return [channel.channelConfiguration.organization, channel.channelConfiguration.project, channel.channelConfiguration.repository];
        }
    })();
    return [...where, picked].filter(Boolean).join(" · ");
};

export const readSummary = async (summary: ProjectSummary): Promise<ProjectSummaryView> => {
    const { goal, code, ...rest } = summary;
    const channel = code && (await openConnector(summary.id, code)).settings?.channel;
    return { ...rest, ...(await openGoal(summary.id, goal)), repo: channel && channelName(channel) };
};

export const readProject = async (detail: ProjectDetail): Promise<ProjectView> => {
    const { goal, code, connectors, ...rest } = detail;
    const [goalView, connectorViews] = await Promise.all([openGoal(detail.id, goal), Promise.all(connectors.map((item) => openConnector(detail.id, item)))]);
    const repo = connectorViews.find((item) => item.id === code?.id)?.settings?.channel;
    return { ...rest, ...goalView, repo: repo && channelName(repo), connectors: connectorViews };
};

//-- Sealed to the tenant key; key sync then adds the project's agents (requested here, run once the save is in).

//-- undefined for an empty goal: the project then has none
export const sealGoal = (projectId: string, goal: string) => {
    const text = goal.trim().slice(0, GOAL_MAX);
    requestKeySync();
    return text ? sealContent(text, contentContext.projectGoal(unlockedTenantId(), projectId)) : Promise.resolve(undefined);
};

//-- a project's knowledge, or the company's (no project)
export const sealKnowledge = (projectId: string | undefined, kind: KnowledgeKind, content: KnowledgeContent) => {
    requestKeySync();
    return sealContent(readKnowledge(content), knowledgeContext(unlockedTenantId(), projectId, kind));
};

//-- a project's settings for a connector, always under the connector's context (a moved channel is re-sealed on save):
//-- a channel kind's configuration, with the project's picks and notes (ConnectorProjectSettings) beside it
export const sealConnectorSettings = (projectId: string, connectorRef: string, kind: ConnectorKind, settings: ConnectorSettings) => {
    requestKeySync();
    const value = {
        ...(channelProviderOf(kind) && settings.channel?.channelConfiguration),
        ...(settings.picks && { picks: settings.picks }),
        ...(settings.notes && { notes: settings.notes }),
    };
    return sealContent(value, contentContext.projectConnector(unlockedTenantId(), projectId, connectorRef));
};

//-- a connector's details (for the company key now; key sync adds the agents allowed)
export const sealConnector = (ref: string, value: unknown) => {
    requestKeySync();
    return sealContent(value, contentContext.connector(unlockedTenantId(), ref, "details"));
};

export const openConnectorDetails = async (ref: string, envelope?: Envelope): Promise<Record<string, string> | undefined> => {
    if (!envelope) return undefined;
    try {
        const value = await openContent(envelope, contentContext.connector(unlockedTenantId(), ref, "details"));
        return value && typeof value === "object" ? Object.fromEntries(Object.entries(value).filter((entry): entry is [string, string] => typeof entry[1] === "string")) : undefined;
    } catch {
        return undefined;
    }
};

//-- an agent's own chat app credentials: for the tenant key now, the agent's keys by key sync
export const sealAgentChannel = (agentId: string, ref: string, secret: AgentChannelSecret) => {
    requestKeySync();
    return sealContent(secret, contentContext.agentChannel(unlockedTenantId(), agentId, ref));
};

//-- who may write to an agent's bot (design/chat-socket-plan.md §11.2a): sealed like its credentials, but read back here
export const sealAgentChannelAccess = (agentId: string, ref: string, access: AgentChannelAccess) => {
    requestKeySync();
    return sealContent(access, contentContext.agentChannelAccess(unlockedTenantId(), agentId, ref));
};

export const openAgentChannelAccess = async (agentId: string, ref: string, envelope?: Envelope): Promise<AgentChannelAccess | undefined> => {
    if (!envelope) return undefined;
    try {
        const checked = checkChannelAccess(await openContent(envelope, contentContext.agentChannelAccess(unlockedTenantId(), agentId, ref)));
        return "access" in checked ? checked.access : undefined;
    } catch {
        return undefined;
    }
};

//-- an agent's SSH private key (docs/agent-git-access-plan.md §1): for the tenant key now, the agent's keys by key sync;
//-- never read back here
export const sealAgentGitKey = (agentId: string, ref: string, secret: AgentGitKeySecret) => {
    requestKeySync();
    return sealContent(secret, contentContext.agentGitKey(unlockedTenantId(), agentId, ref));
};

//-- a project environment's URL (§3.2), bound to its name
export const sealEnvironmentUrl = (projectId: string, name: string, url: string) => {
    requestKeySync();
    return sealContent(url, contentContext.projectEnvironment(unlockedTenantId(), projectId, name));
};

export const openEnvironmentUrl = async (projectId: string, name: string, envelope: Envelope): Promise<string | undefined> => {
    try {
        const value = await openContent(envelope, contentContext.projectEnvironment(unlockedTenantId(), projectId, name));
        return typeof value === "string" ? value : undefined;
    } catch {
        return undefined;
    }
};
