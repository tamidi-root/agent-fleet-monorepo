import { createContext, useContext } from "react";

//-- the agent whose chat the panel shows (components/chat-panel.tsx)
export interface ChatAgent {
    id: string;
    name: string;
    avatarUrl?: string;
}

export const ChatPanelContext = createContext<{ openChat: (agent: ChatAgent) => void }>({ openChat: () => undefined });

//-- opens the chat panel with an agent (another agent's chat replaces the one shown)
export const useChatPanel = () => useContext(ChatPanelContext);
