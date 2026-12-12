import { getText, Tlt } from "@clairejs/react";
import type { CSSProperties, ReactNode } from "react";

import { type ChatAgent, useChatPanel } from "../helpers/chat-panel";

import "./agent-chat-link.css";

//-- An agent's avatar (and name) anywhere on the console: a click opens the chat with the agent in the side panel.
//-- onOpen runs first, for a dialog to close before the chat comes in.
export function AgentChatLink({ agent, onOpen, title, style, children }: { agent: ChatAgent; onOpen?: () => void; title?: string; style?: CSSProperties; children: ReactNode }) {
    const { openChat } = useChatPanel();
    const label = getText(<Tlt id="team.chat.open" data={{ name: agent.name }} />);
    return (
        <button
            className="agent-chat-link"
            type="button"
            aria-label={label}
            title={title || label}
            style={style}
            onClick={(event) => {
                event.stopPropagation();
                onOpen?.();
                openChat({ id: agent.id, name: agent.name, ...(agent.avatarUrl && { avatarUrl: agent.avatarUrl }) });
            }}>
            {children}
        </button>
    );
}
