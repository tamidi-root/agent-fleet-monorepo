import { createContext, useContext } from "react";

//-- the agent whose chat the panel shows (components/chat-panel.tsx)
export interface ChatAgent {
    id: string;
    name: string;
    avatarUrl?: string;
}

//-- a task the next message is about: to ask about it, or as the review that reopens it (recorded before the message is sent)
export interface ChatTaskRef {
    id: string;
    summary: string;
    review?: { record: (text: string) => Promise<void> };
}

export const ChatPanelContext = createContext<{ openChat: (agent: ChatAgent, task?: ChatTaskRef) => void }>({ openChat: () => undefined });

//-- opens the chat panel with an agent (another agent's chat replaces the one shown), optionally about a task
export const useChatPanel = () => useContext(ChatPanelContext);
