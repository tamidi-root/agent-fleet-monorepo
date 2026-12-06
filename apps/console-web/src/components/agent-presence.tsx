import { getAPI } from "@clairejs/client";
import { getText, Tlt } from "@clairejs/react";
import { useCallback, useEffect, useState } from "react";

import { AGENT_SEEN_RECENTLY_MS, type AgentPresence, ChatApi, formatAge, RealtimeEventType } from "common";

import { useRealtime } from "../helpers/realtime";

//-- read again this often: the age shown grows, and a drop the console didn't hear is caught
const REFRESH_MS = 60_000;

//-- "4m ago", "just now", or a date for older ones
const ago = (timestamp: number, now: number) => {
    const age = formatAge(timestamp, now);
    if (age === "now") return getText(<Tlt id="team.justNow" />);
    return /^\d+[mhd]$/.test(age) ? getText(<Tlt id="team.ago" data={{ age }} />) : age;
};

//-- Whether the agent is running, beside its name in the chat panel: a solid dot while its wake socket is connected, a
//-- ring when it reported within AGENT_SEEN_RECENTLY_MS, grey otherwise.
export function AgentPresenceLine({ agentId }: { agentId: string }) {
    //-- what the platform said, and when it was read (the ages are counted from then)
    const [presence, setPresence] = useState<AgentPresence & { readAt: number }>();
    const load = useCallback(async () => {
        const result = await getAPI(ChatApi).presence(agentId);
        if (result) setPresence({ ...result, readAt: Date.now() });
    }, [agentId]);
    useEffect(() => {
        (async () => {
            const result = await getAPI(ChatApi).presence(agentId);
            if (result) setPresence({ ...result, readAt: Date.now() });
        })();
        const timer = window.setInterval(() => void load(), REFRESH_MS);
        return () => window.clearInterval(timer);
    }, [agentId, load]);
    useRealtime([RealtimeEventType.AGENT_PRESENCE], () => void load(), agentId);

    if (!presence) return null;
    const now = presence.readAt;
    const state = presence.online ? "online" : presence.seenAt && now - presence.seenAt < AGENT_SEEN_RECENTLY_MS ? "recent" : "offline";
    const label =
        state === "online" ? (
            <Tlt id="team.chat.online" />
        ) : state === "recent" && presence.seenAt ? (
            <Tlt id="team.chat.seen" data={{ age: ago(presence.seenAt, now) }} />
        ) : presence.seenAt ? (
            <Tlt id="team.chat.offlineSeen" data={{ age: ago(presence.seenAt, now) }} />
        ) : (
            <Tlt id="team.chat.offline" />
        );
    return (
        <span className="presence" data-state={state}>
            <span className={`presence-dot ${state}`} aria-hidden="true" />
            <span>{label}</span>
        </span>
    );
}
