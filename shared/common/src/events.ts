//-- One schema for every inbound event, whatever the provider (design notes §10).
export type ChannelType = "team_chat" | "email" | "code_host" | "direct";

export interface NormalizedEvent {
    channel_type: ChannelType;
    provider: string; //-- slack, github, relay, ...
    space: string;
    thread_id?: string;
    sender: { agent_id: string } | { external: string };
    mentions: string[];
    text: string;
    attachments: { name: string; url: string }[];
    ts: string; //-- ISO 8601
    refs: string[]; //-- e.g. ["ORD-12", "#142"]
}

//-- Platform events on the EventBridge bus.
export type PlatformEventType = "agent.hired" | "agent.archived" | "computer.registered" | "computer.removed";
