import type { BrowserSessionOffer } from "./browser-session";

//-- The console's chat with an agent (design/agent-runtime-plan.md §9): relay messages on one thread per agent, sealed
//-- for the agent and the tenant key. Files are encrypted in the browser with a key of their own, stored in the agent's
//-- folder of the company's storage (chat/<random>), and referenced from the message.

export const chatThread = (agentId: string) => `console:${agentId}`;

//-- A project's team chat (design/focus-mode-plan.md): one thread per project where the company's people, the secretary,
//-- the PM and the engineers talk. Who is @mentioned gets it (no one: the PM); everyone on it reads the whole thread.
const TEAM_THREAD_PREFIX = "team:";
export const teamThread = (projectId: string) => `${TEAM_THREAD_PREFIX}${projectId}`;
//-- the project of a team chat thread; undefined for any other thread
export const teamProjectOf = (threadKey: string) => (threadKey.startsWith(TEAM_THREAD_PREFIX) ? threadKey.slice(TEAM_THREAD_PREFIX.length) || undefined : undefined);

export const CHAT_FILE_TYPES: Record<string, string> = {
    "image/png": "png",
    "image/jpeg": "jpg",
    "image/svg+xml": "svg",
    "application/pdf": "pdf",
    "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet": "xlsx",
    "text/csv": "csv",
    "application/vnd.openxmlformats-officedocument.wordprocessingml.document": "docx",
    "text/markdown": "md",
    "text/plain": "txt",
};
export const CHAT_FILE_ACCEPT = ".png,.jpg,.jpeg,.svg,.pdf,.xlsx,.csv,.docx,.md,.txt";
export const CHAT_FILE_MAX_BYTES = 20 * 1024 * 1024;
export const CHAT_TEXT_MAX = 8000;
//-- a stored chat file's object key, in its sender's folder
export const CHAT_OBJECT_KEY = /^chat\/[A-Za-z0-9_-]{16,40}$/;
//-- files in one message on the internal channel (docs/internal-channel-plan.md §3)
export const MESSAGE_FILES_MAX = 10;

//-- a file in a chat message: where it is and the key that opens it (inside the sealed message only)
export interface ChatFile {
    name: string;
    type: string;
    size: number;
    objectKey: string;
    key: string; //-- AES-256-GCM key, base64url
    nonce: string; //-- base64url
}

//-- What a chat message refers to:
//-- task: written from a task, to ask about it, or (review) as the owner's feedback when they reopen it; the summary is
//-- what it was called then, shown while the task itself can't be read
//-- reply_message: an answer to an earlier message in the same chat, with a few words of it (in case it isn't loaded)
export type ChatRef =
    | { kind: "task"; id: string; summary?: string; review?: "REOPEN" }
    | { kind: "reply_message"; id: string; text: string; fromAgent: boolean };

//-- the words of a replied message kept with the reply
export const CHAT_REPLY_EXCERPT_MAX = 280;

//-- the plaintext of a chat message
export interface ChatContent {
    text: string;
    files?: ChatFile[];
    //-- the agent hands its browser over to the owner (a captcha it can't pass alone): see browser-session.ts
    browserSession?: BrowserSessionOffer;
    //-- what the message refers to, each kind shown in its own way with the message
    refs?: ChatRef[];
    //-- the writer's IANA time zone, from their browser: the agent reads times they give in it
    timeZone?: string;
}
