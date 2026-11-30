import {
    channelName,
    type ChannelSettings,
    contentContext,
    type Envelope,
    GOAL_MAX,
    type KnowledgeContent,
    type KnowledgeItemInfo,
    type KnowledgeKind,
    type ProjectChannelInfo,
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

export interface KnowledgeView extends Omit<KnowledgeItemInfo, "content"> {
    name: string;
    detail?: string;
    unreadable?: boolean;
}

export interface ChannelView extends ProjectChannelInfo {
    settings?: ChannelSettings; //-- unset: unreadable
}

interface GoalView {
    goal?: string;
    unreadableGoal?: boolean;
    repo?: string;
}

export type ProjectSummaryView = Omit<ProjectSummary, "goal" | "codeChannel"> & GoalView;

export type ProjectView = Omit<ProjectDetail, "goal" | "codeChannel" | "knowledge" | "channels"> &
    GoalView & {
        knowledge: KnowledgeView[];
        channels: ChannelView[];
    };

const openGoal = async (projectId: string, goal?: Envelope): Promise<Pick<GoalView, "goal" | "unreadableGoal">> => {
    if (!goal) return {};
    try {
        return { goal: readGoal(await openContent(goal, contentContext.projectGoal(unlockedTenantId(), projectId))) || undefined };
    } catch {
        return { unreadableGoal: true };
    }
};

const openChannel = async (projectId: string, channel: ProjectChannelInfo): Promise<ChannelSettings | undefined> => {
    try {
        return readChannel(channel.channelType, await openContent(channel.channelConfiguration, contentContext.channel(unlockedTenantId(), projectId, channel.channelType)));
    } catch {
        return undefined;
    }
};

const openKnowledge = async (projectId: string, item: KnowledgeItemInfo): Promise<KnowledgeView> => {
    const { content, ...rest } = item;
    try {
        return { ...rest, ...readKnowledge(await openContent(content, contentContext.knowledge(unlockedTenantId(), projectId, item.kind))) };
    } catch {
        return { ...rest, name: "", unreadable: true };
    }
};

export const readSummary = async (summary: ProjectSummary): Promise<ProjectSummaryView> => {
    const { goal, codeChannel, ...rest } = summary;
    const settings = codeChannel && (await openChannel(summary.id, codeChannel));
    return { ...rest, ...(await openGoal(summary.id, goal)), repo: settings && channelName(settings) };
};

export const readProject = async (detail: ProjectDetail): Promise<ProjectView> => {
    const { goal, codeChannel, knowledge, channels, ...rest } = detail;
    const [goalView, knowledgeViews, channelViews] = await Promise.all([
        openGoal(detail.id, goal),
        Promise.all(knowledge.map((item) => openKnowledge(detail.id, item))),
        Promise.all(channels.map(async (channel) => ({ ...channel, settings: await openChannel(detail.id, channel) }))),
    ]);
    const code = channelViews.find((channel) => channel.id === codeChannel?.id)?.settings;
    return { ...rest, ...goalView, repo: code && channelName(code), knowledge: knowledgeViews, channels: channelViews };
};

//-- Sealed to the tenant key; key sync then adds the project's agents (requested here, run once the save is in).

//-- undefined for an empty goal: the project then has none
export const sealGoal = (projectId: string, goal: string) => {
    const text = goal.trim().slice(0, GOAL_MAX);
    requestKeySync();
    return text ? sealContent(text, contentContext.projectGoal(unlockedTenantId(), projectId)) : Promise.resolve(undefined);
};

export const sealKnowledge = (projectId: string, kind: KnowledgeKind, content: KnowledgeContent) => {
    requestKeySync();
    return sealContent(readKnowledge(content), contentContext.knowledge(unlockedTenantId(), projectId, kind));
};

export const sealChannel = (projectId: string, settings: ChannelSettings) => {
    requestKeySync();
    return sealContent(settings.channelConfiguration, contentContext.channel(unlockedTenantId(), projectId, settings.channelType));
};

//-- an agent's mailbox password as a secret card: for the tenant key now, the agent's keys by key sync
export const sealMailboxPassword = (email: string, password: string) => {
    requestKeySync();
    return sealContent({ password }, contentContext.agentMailbox(unlockedTenantId(), email));
};
