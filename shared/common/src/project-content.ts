import type { AiProviderType } from "./models/ai-provider";
import type { KnowledgeKind } from "./models/project";
import type { ChannelProvider } from "./project-channel";

//-- A project's confidential content (design/encryption-plan.md §3): the goal, knowledge items and channel
//-- configuration are envelopes written and read in the owner's browser. The platform can't check them, so the
//-- limits below are the browser's.

export const GOAL_MAX = 4096;
export const KNOWLEDGE_NAME_MAX = 256;
//-- direct text; a longer one goes in as a file
export const KNOWLEDGE_DETAIL_MAX = 50_000;

//-- a knowledge file: where it is and the key that opens it (inside the sealed content only), as a chat file
export interface KnowledgeFile {
    name: string;
    type: string;
    size: number;
    objectKey: string;
    key: string; //-- AES-256-GCM key, base64url
    nonce: string; //-- base64url
}

//-- an item is direct text (detail) or one file
export interface KnowledgeContent {
    name: string;
    detail?: string;
    file?: KnowledgeFile;
}

//-- What each envelope is, bound into it: ciphertext moved to another project, item kind or channel type won't open.
export const contentContext = {
    projectGoal: (tenantId: string, projectId: string) => `${tenantId}/project/${projectId}/goal`,
    knowledge: (tenantId: string, projectId: string, kind: KnowledgeKind) => `${tenantId}/project/${projectId}/knowledge/${kind}`,
    //-- company knowledge (no project), read by every agent
    companyKnowledge: (tenantId: string, kind: KnowledgeKind) => `${tenantId}/company/knowledge/${kind}`,
    channel: (tenantId: string, projectId: string, channelType: ChannelProvider) => `${tenantId}/project/${projectId}/channel/${channelType}`,
    //-- an AI provider's key, as a secret card for the company's agents
    aiProvider: (tenantId: string, type: AiProviderType) => `${tenantId}/ai-provider/${type}`,
    //-- an agent's own chat channel (its Slack or Lark app's credentials), bound to the ref chosen when it was added
    agentChannel: (tenantId: string, agentId: string, ref: string) => `${tenantId}/agent/${agentId}/channel/${ref}`,
    agentChannelAccess: (tenantId: string, agentId: string, ref: string) => `${tenantId}/agent/${agentId}/channel/${ref}/access`,
    //-- an agent's SSH private key (git only), bound to the ref chosen when it was made
    agentGitKey: (tenantId: string, agentId: string, ref: string) => `${tenantId}/agent/${agentId}/git-key/${ref}`,
    //-- a task's content, latest checkpoint and outputs, bound to the ref its writer chose
    task: (tenantId: string, ref: string, part: "content" | "progress" | "outputs") => `${tenantId}/task/${ref}/${part}`,
    //-- a computer's one-time registration secret (until its key is pinned)
    computerSecret: (tenantId: string, computerId: string) => `${tenantId}/computer/${computerId}/secret`,
    //-- a connector's details and shared credential, bound to the ref chosen when it was added
    connector: (tenantId: string, ref: string, part: "details" | "secret" | "client" | "refresh") => `${tenantId}/connector/${ref}/${part}`,
    //-- what the console asks of the secretary for a connector, and its answer
    connectorRequest: (tenantId: string, ref: string, requestRef: string, part: "input" | "output") => `${tenantId}/connector/${ref}/request/${requestRef}/${part}`,
    //-- a project's settings for a connector
    projectConnector: (tenantId: string, projectId: string, connectorRef: string) => `${tenantId}/project/${projectId}/connector/${connectorRef}`,
    //-- a hand-in, review, re-estimate or revision of a task, bound to the task and the event's own ref
    taskEvent: (tenantId: string, taskRef: string, eventRef: string) => `${tenantId}/task/${taskRef}/event/${eventRef}`,
    //-- a relay message, bound to its thread and the sender's outbox key
    relay: (tenantId: string, threadKey: string, dedupeKey: string) => `${tenantId}/relay/${threadKey}/${dedupeKey}`,
    //-- a version of a company's own skill (its SKILL.md), read by the agents it is assigned to
    skill: (tenantId: string, skillId: string, version: number) => `${tenantId}/skill/${skillId}/${version}`,
    //-- an object in an agent's memory folder (an op log, a snapshot, a knowledge document), bound to its key
    memory: (tenantId: string, agentId: string, key: string) => `${tenantId}/agent/${agentId}/memory/${key}`,
    //-- a project's secret (ProjectSecretContent), bound to its name: a value can't be moved to another name or project
    projectSecret: (tenantId: string, projectId: string, name: string) => `${tenantId}/project/${projectId}/secret/${name}`,
    //-- a shared memory layer's key: the company's, or a project's (docs/shared-memory-plan.md)
    memoryLayer: (tenantId: string, projectId?: string) => (projectId ? `${tenantId}/memory/project/${projectId}` : `${tenantId}/memory/company`),
};

//-- A project's secret (design/project-secrets-plan.md): its name is an environment variable's, its value text
export const PROJECT_SECRET_NAME = /^[A-Z][A-Z0-9_]{0,63}$/;
export const PROJECT_SECRET_VALUE_MAX = 16_384;
export const PROJECT_SECRET_NOTE_MAX = 200;

//-- the plaintext of a project secret's envelope
export interface ProjectSecretContent {
    value: string;
}

//-- an item's context: its project's, or the company's
export const knowledgeContext = (tenantId: string, projectId: string | undefined, kind: KnowledgeKind) =>
    projectId ? contentContext.knowledge(tenantId, projectId, kind) : contentContext.companyKnowledge(tenantId, kind);

//-- the plaintext of an agent's mailbox secret card
export interface MailboxCard {
    password: string;
}

const fields = (value: unknown): Record<string, unknown> => (value && typeof value === "object" && !Array.isArray(value) ? Object.fromEntries(Object.entries(value)) : {});
const text = (value: unknown, max: number) => (typeof value === "string" ? value.trim().slice(0, max) : "");

const readFile = (value: unknown): KnowledgeFile | undefined => {
    const file = fields(value);
    const [name, type, objectKey, key, nonce] = [text(file.name, KNOWLEDGE_NAME_MAX), text(file.type, 128), text(file.objectKey, 128), text(file.key, 64), text(file.nonce, 64)];
    const size = typeof file.size === "number" && Number.isFinite(file.size) ? file.size : 0;
    return name && objectKey && key && nonce ? { name, type, size, objectKey, key, nonce } : undefined;
};

export const readKnowledge = (value: unknown): KnowledgeContent => {
    const content = fields(value);
    const detail = text(content.detail, KNOWLEDGE_DETAIL_MAX);
    const file = readFile(content.file);
    return { name: text(content.name, KNOWLEDGE_NAME_MAX), ...(detail ? { detail } : {}), ...(file ? { file } : {}) };
};

export const readGoal = (value: unknown) => text(value, GOAL_MAX);
