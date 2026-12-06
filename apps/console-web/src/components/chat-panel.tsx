import { getText, Tlt } from "@clairejs/react";
import { useNavigator } from "@clairejs/react-web";
import { type ReactNode, useCallback, useEffect, useMemo, useState } from "react";
import { Icon } from "ui";

import { type ChatAgent, ChatPanelContext, type ChatTaskRef } from "../helpers/chat-panel";
import { AgentChat } from "./agent-chat";
import { MemberAvatar } from "./projects-common";

import "./chat-panel.css";

//-- The chat with an agent, in a panel that slides in from the right over any page (the team list, an agent's page, Need
//-- attention): the whole height of the window for the conversation, and it stays open while the owner moves around.

export function ChatPanelProvider({ children }: { children: ReactNode }) {
    const [agent, setAgent] = useState<ChatAgent>();
    const [task, setTask] = useState<ChatTaskRef>();
    //-- mounted closed first, then opened, so it slides in
    const [shown, setShown] = useState(false);

    const openChat = useCallback((next: ChatAgent, about?: ChatTaskRef) => {
        setAgent(next);
        setTask(about);
        requestAnimationFrame(() => setShown(true));
    }, []);
    const close = useCallback(() => setShown(false), []);
    const navigator = useNavigator();

    useEffect(() => {
        if (!shown) return;
        const onKey = (event: KeyboardEvent) => event.key === "Escape" && !document.querySelector('[role="dialog"][aria-modal="true"]') && close();
        window.addEventListener("keydown", onKey);
        return () => window.removeEventListener("keydown", onKey);
    }, [shown, close]);

    const value = useMemo(() => ({ openChat }), [openChat]);
    return (
        <ChatPanelContext.Provider value={value}>
            {children}
            {agent && (
                <aside
                    className={`chat-panel ${shown ? "open" : ""}`}
                    aria-label={getText(<Tlt id="team.chat.title" data={{ name: agent.name }} />)}
                    aria-hidden={!shown}
                    onTransitionEnd={() => !shown && setAgent(undefined)}>
                    <div className="chat-panel-head">
                        <MemberAvatar agent={agent} style={{ width: 28, height: 28, fontSize: 11 }} />
                        <span className="chat-panel-name">{agent.name}</span>
                        <button className="btn ghost sm" type="button" aria-label={getText(<Tlt id="team.chat.close" />)} onClick={close} style={{ width: 30, padding: 0 }}>
                            <Icon name="close" size={16} />
                        </button>
                    </div>
                    <div className="chat-panel-body">
                        <AgentChat
                            key={agent.id}
                            agentId={agent.id}
                            agentName={agent.name}
                            task={task}
                            onTaskDone={() => setTask(undefined)}
                            onOpenAgent={() => {
                                close();
                                navigator.navigate(`/team/${agent.id}?edit=computer`);
                            }}
                        />
                    </div>
                </aside>
            )}
        </ChatPanelContext.Provider>
    );
}
