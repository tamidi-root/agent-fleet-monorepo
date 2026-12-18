//-- Live signals from the platform to an open console, over the WebSocket API (wss.<domain>). An event only says that
//-- something changed: the console fetches what it shows as usual (content stays sealed and is opened in the browser).
//-- Delivery is best effort; the console catches up when it opens and after its socket reconnects.

//-- the one channel every signed-in console joins; the server sends to each member's own sockets, never to everyone
export const EVENTS_CHANNEL = "events";

export enum RealtimeEventType {
    //-- something only the owner's browser can do: pin a computer, make an agent's key, add readers, hand memory over
    KEY_SYNC = "KEY_SYNC",
    //-- a message in an agent's console chat (data.agentId; fromAgent when the agent wrote it), or the chat was read
    CHAT = "CHAT",
    //-- an agent's tasks changed (data.agentId)
    TASKS = "TASKS",
    //-- a computer registered, was given or taken back, or changed status
    COMPUTERS = "COMPUTERS",
    //-- an agent's memory figures or its move changed (data.agentId)
    MEMORY = "MEMORY",
    //-- the company's memory storage changed (e.g. its AWS stack reported back)
    MEMORY_SETTING = "MEMORY_SETTING",
    //-- knowledge was added, changed or removed (by the owner or an agent)
    KNOWLEDGE = "KNOWLEDGE",
    //-- the company's own skills changed (added, a new version, retired)
    SKILLS = "SKILLS",
    //-- an item in Need attention was raised or closed (data.agentId: the agent that raised it)
    ATTENTION = "ATTENTION",
    //-- an agent's own chat channels changed, or its computer reported on one (data.agentId)
    AGENT_CHANNELS = "AGENT_CHANNELS",
    //-- the inboxes an agent may read changed, or its computer reported its login to one (data.agentId)
    AGENT_MAILBOXES = "AGENT_MAILBOXES",
    //-- the company's mana changed (a purchase paid, usage read from LiteLLM)
    MANA = "MANA",
    //-- a bill was issued or paid
    BILLS = "BILLS",
    //-- the company was restricted for an unpaid bill, or the restriction was lifted
    RESTRICTION = "RESTRICTION",
    //-- an agent's wake socket connected or dropped: it came online or went offline (data.agentId)
    AGENT_PRESENCE = "AGENT_PRESENCE",
    //-- an agent started or stopped writing its reply in the console chat (data.agentId, typing; projectId: in that
    //-- project's team chat)
    CHAT_TYPING = "CHAT_TYPING",
    //-- a message in a project's team chat (data.projectId; agentId when an agent wrote it), or the chat was read
    TEAM_CHAT = "TEAM_CHAT",
    //-- a connector's sign-in was lost, or the tenant owner signed in again (the side menu's badge, the connectors list)
    CONNECTORS = "CONNECTORS",
}

export interface RealtimeEvent {
    type: RealtimeEventType;
    //-- the company it concerns: a console shows one company at a time and ignores the others' events
    tenantId: string;
    agentId?: string;
    //-- CHAT: the agent wrote the message (the console chimes and counts it unread)
    fromAgent?: boolean;
    //-- CHAT_TYPING: started (true) or stopped
    typing?: boolean;
    //-- TEAM_CHAT, CHAT_TYPING: the project whose team chat it is
    projectId?: string;
}

//-- an agent that started writing and said nothing more is taken as stopped after this (it says it again meanwhile)
export const CHAT_TYPING_TTL_MS = 120_000;
//-- an agent whose wake socket is down but whose runtime reported within this is shown as seen recently
export const AGENT_SEEN_RECENTLY_MS = 15 * 60_000;

export const isRealtimeEvent = (value: unknown): value is RealtimeEvent =>
    typeof value === "object" &&
    value !== null &&
    "type" in value &&
    "tenantId" in value &&
    typeof value.tenantId === "string" &&
    Object.values<unknown>(RealtimeEventType).includes(value.type);

//-- The agent's own channel (agent-runtime's wake socket): the platform tells a running agent that something waits for
//-- it, so it asks its inbox now instead of at its next poll. A signal carries no content and no command: the agent still
//-- reads its inbox over the API as always, and its polling stays as the backup for a signal lost on a reconnect.
export const AGENT_CHANNEL = "agent";

export enum AgentSignalKind {
    //-- something new on its inbox queue: ask the inbox (and the conversations under way) now
    INBOX = "INBOX",
    //-- the owner opened its chat in the console: a message is likely soon; get ready (config, the model's tooling)
    WARM = "WARM",
    //-- something in its config changed (design/chat-socket-plan.md §12): read the config now
    CONFIG = "CONFIG",
    //-- a shared memory layer it reads has new ops (docs/shared-memory-plan.md): fetch them now
    MEMORY = "MEMORY",
}

export interface AgentSignal {
    kind: AgentSignalKind;
}
