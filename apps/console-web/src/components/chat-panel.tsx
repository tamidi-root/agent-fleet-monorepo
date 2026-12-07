import { getAPI } from "@clairejs/client";
import { getText, Tlt } from "@clairejs/react";
import { useNavigator } from "@clairejs/react-web";
import { type ReactNode, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Icon } from "ui";

import { ChatApi, type ChatUnreadResponse, RealtimeEventType } from "common";

import { type ChatAgent, ChatPanelContext, type ChatTaskRef } from "../helpers/chat-panel";
import { chime, ChatUnreadContext } from "../helpers/chat-unread";
import { useRealtime } from "../helpers/realtime";
import { AgentChat } from "./agent-chat";
import { AgentPresenceLine } from "./agent-presence";
import { MemberAvatar } from "./projects-common";

import "./chat-panel.css";

//-- The chat with an agent, in a panel that slides in from the right over any page (the team list, an agent's page, Need
//-- attention): the whole height of the window for the conversation, and it stays open while the owner moves around.
//-- It also keeps the agents' unread counts (the red count on Message buttons) and chimes when an agent writes, unless
//-- that agent's chat is in front of the person.

export function ChatPanelProvider({ children }: { children: ReactNode }) {
    const [agent, setAgent] = useState<ChatAgent>();
    const [task, setTask] = useState<ChatTaskRef>();
    //-- mounted closed first, then opened, so it slides in
    const [shown, setShown] = useState(false);
    //-- slid to the right, a strip left to bring it back
    const [collapsed, setCollapsed] = useState(false);

    const [unread, setUnread] = useState<ReadonlyMap<string, number>>(new Map());
    const take = useCallback((response: ChatUnreadResponse | undefined) => {
        if (response) setUnread(new Map(response.agents.map((entry) => [entry.agentId, entry.count])));
    }, []);
    const refresh = useCallback(async () => take(await getAPI(ChatApi).unread()), [take]);
    //-- the chat is in view: what the agent wrote so far is read (opened: it just opened, and the agent gets ready)
    const markRead = useCallback(async (agentId: string, opened = false) => take(await getAPI(ChatApi).read(agentId, { opened })), [take]);
    useEffect(() => {
        (async () => take(await getAPI(ChatApi).unread()))();
    }, [take]);

    //-- the agent whose chat is open, for the live events
    const viewing = useRef<string>(undefined);
    useEffect(() => {
        viewing.current = shown && !collapsed && agent ? agent.id : undefined;
    }, [shown, collapsed, agent]);
    const inFront = () => document.visibilityState === "visible" && document.hasFocus();

    useRealtime([RealtimeEventType.CHAT], (event) => {
        //-- after a reconnect: whatever came meanwhile
        if (!event) return void refresh();
        if (!event.fromAgent || !event.agentId) return;
        const open = viewing.current === event.agentId;
        if (!open || !inFront()) chime();
        if (open && inFront()) void markRead(event.agentId);
        else void refresh();
    });

    //-- back to the tab with a chat open: what came meanwhile is read now
    useEffect(() => {
        const back = () => viewing.current && inFront() && void markRead(viewing.current);
        window.addEventListener("focus", back);
        document.addEventListener("visibilitychange", back);
        return () => {
            window.removeEventListener("focus", back);
            document.removeEventListener("visibilitychange", back);
        };
    }, [markRead]);

    const openChat = useCallback(
        (next: ChatAgent, about?: ChatTaskRef) => {
            setAgent(next);
            setTask(about);
            setCollapsed(false);
            requestAnimationFrame(() => setShown(true));
            void markRead(next.id, true);
        },
        [markRead],
    );
    const close = useCallback(() => setShown(false), []);
    const expand = () => {
        setCollapsed(false);
        if (agent) void markRead(agent.id);
    };

    //-- the strip keeps its room: the page leaves it free
    useEffect(() => {
        const railed = shown && collapsed;
        document.body.classList.toggle("chat-railed", railed);
        return () => document.body.classList.remove("chat-railed");
    }, [shown, collapsed]);
    const navigator = useNavigator();

    useEffect(() => {
        if (!shown || collapsed) return;
        const onKey = (event: KeyboardEvent) => event.key === "Escape" && !document.querySelector('[role="dialog"][aria-modal="true"]') && close();
        window.addEventListener("keydown", onKey);
        return () => window.removeEventListener("keydown", onKey);
    }, [shown, collapsed, close]);

    const value = useMemo(() => ({ openChat }), [openChat]);
    return (
        <ChatPanelContext.Provider value={value}>
            <ChatUnreadContext.Provider value={unread}>{children}</ChatUnreadContext.Provider>
            {agent && (
                <aside
                    className={`chat-panel ${shown ? "open" : ""} ${collapsed ? "collapsed" : ""}`}
                    aria-label={getText(<Tlt id="team.chat.title" data={{ name: agent.name }} />)}
                    aria-hidden={!shown}
                    onTransitionEnd={(event) => event.target === event.currentTarget && !shown && setAgent(undefined)}>
                    {collapsed && (
                        <button className="chat-panel-rail" type="button" aria-label={getText(<Tlt id="team.chat.expand" data={{ name: agent.name }} />)} title={getText(<Tlt id="team.chat.expand" data={{ name: agent.name }} />)} onClick={expand}>
                            <Icon name="expand" size={18} />
                            <span style={{ position: "relative" }}>
                                <MemberAvatar agent={agent} style={{ width: 28, height: 28, fontSize: 11 }} />
                                {!!unread.get(agent.id) && <span className="unread-badge">{unread.get(agent.id)}</span>}
                            </span>
                        </button>
                    )}
                    <div className="chat-panel-head" inert={collapsed}>
                        <MemberAvatar agent={agent} style={{ width: 28, height: 28, fontSize: 11 }} />
                        <span className="chat-panel-who">
                            <span className="chat-panel-name">{agent.name}</span>
                            <AgentPresenceLine agentId={agent.id} />
                        </span>
                        <button className="btn ghost sm" type="button" aria-label={getText(<Tlt id="team.chat.collapse" />)} title={getText(<Tlt id="team.chat.collapse" />)} onClick={() => setCollapsed(true)} style={{ width: 30, padding: 0 }}>
                            <Icon name="collapse" size={16} />
                        </button>
                        <button className="btn ghost sm" type="button" aria-label={getText(<Tlt id="team.chat.close" />)} title={getText(<Tlt id="team.chat.close" />)} onClick={close} style={{ width: 30, padding: 0 }}>
                            <Icon name="close" size={16} />
                        </button>
                    </div>
                    <div className="chat-panel-body" inert={collapsed}>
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
