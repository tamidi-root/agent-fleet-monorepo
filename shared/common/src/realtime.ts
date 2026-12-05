//-- Live signals from the platform to an open console, over the WebSocket API (wss.<domain>). An event only says that
//-- something changed: the console fetches what it shows as usual (content stays sealed and is opened in the browser).
//-- Delivery is best effort; the console catches up when it opens and after its socket reconnects.

//-- the one channel every signed-in console joins; the server sends to each member's own sockets, never to everyone
export const EVENTS_CHANNEL = "events";

export enum RealtimeEventType {
    //-- something only the owner's browser can do: pin a computer, make an agent's key, add readers, hand memory over
    KEY_SYNC = "KEY_SYNC",
    //-- a message in an agent's console chat (data.agentId)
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
    //-- the company's mana changed (a purchase paid, usage read from LiteLLM)
    MANA = "MANA",
    //-- a bill was issued or paid
    BILLS = "BILLS",
    //-- the company was restricted for an unpaid bill, or the restriction was lifted
    RESTRICTION = "RESTRICTION",
}

export interface RealtimeEvent {
    type: RealtimeEventType;
    //-- the company it concerns: a console shows one company at a time and ignores the others' events
    tenantId: string;
    agentId?: string;
}

export const isRealtimeEvent = (value: unknown): value is RealtimeEvent =>
    typeof value === "object" &&
    value !== null &&
    "type" in value &&
    "tenantId" in value &&
    typeof value.tenantId === "string" &&
    Object.values<unknown>(RealtimeEventType).includes(value.type);
