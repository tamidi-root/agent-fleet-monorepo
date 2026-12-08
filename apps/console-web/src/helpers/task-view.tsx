import { getText, Tlt } from "@clairejs/react";

import { checkTaskContent, openJson, type RuntimeTask, TaskStatus, tenantReader } from "common";

import type { CompanyKeys } from "./agent-keys";
import { unlockedKeys } from "./keys";

//-- What the task board and the all-tasks page share: a task row, who's who, and opening sealed task content.

export interface TeamRef {
    id: string;
    name: string;
    avatarUrl?: string;
}

export type Row = { task: RuntimeTask; summary?: string };

//-- a status's badge colour: not started, under way, waiting on others, stuck, to check, finished
export const STATUS_BADGE: Record<TaskStatus, string> = {
    [TaskStatus.READY]: "idle",
    [TaskStatus.IN_PROGRESS]: "act",
    [TaskStatus.WAITING]: "wait",
    [TaskStatus.BLOCKED]: "off",
    [TaskStatus.REVIEW]: "review",
    [TaskStatus.DONE]: "okb",
    [TaskStatus.FAILED]: "off",
    [TaskStatus.CANCELLED]: "idle",
};

//-- opened with the company key and checked against its shape; anything else shows as unreadable
export const open = async <T,>(keys: CompanyKeys, envelope: RuntimeTask["content"] | undefined, context: string, read: (value: unknown) => T | undefined): Promise<T | undefined> => {
    if (!envelope) return undefined;
    try {
        return read(await openJson(envelope, { context, reader: tenantReader(unlockedKeys()), verify: keys.verify }));
    } catch (error) {
        console.warn("[tasks] could not open", context, error);
        return undefined;
    }
};
export const readContent = (value: unknown) => {
    const checked = checkTaskContent(value);
    return "content" in checked ? checked.content : undefined;
};

//-- an agent by id, or the owner (no agent: the owner gave it, or it is a question to them)
export const holder = (agentId: string | undefined, team: TeamRef[]) => {
    const agent = agentId ? team.find((member) => member.id === agentId) : undefined;
    return { name: agent?.name || getText(<Tlt id={agentId ? "projects.tasks.unknownAgent" : "team.tasks.owner"} />), ...(agent?.avatarUrl && { avatarUrl: agent.avatarUrl }) };
};
