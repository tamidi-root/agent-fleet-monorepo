import { getAPI } from "@clairejs/client";
import { getText, Tlt } from "@clairejs/react";
import { Fragment, useEffect, useState } from "react";

import { ActivityApi, type ActivityFeed, type ActivityFeedItem, ActivityFilter, ActivityStatus, formatDate } from "common";

import { useStore } from "../store";
import { AgentChatLink } from "./agent-chat-link";
import { MemberAvatar } from "./projects-common";

const FILTERS = [ActivityFilter.ALL, ActivityFilter.RUNNING, ActivityFilter.DONE];

const STATUS_BADGE: Record<ActivityStatus, string> = {
    [ActivityStatus.RUNNING]: "okb",
    [ActivityStatus.DONE]: "idle",
    [ActivityStatus.WAITING]: "act",
};

//-- verbs the backend logs; anything else shows as written
const KNOWN_VERBS = [
    "created company",
    "created project",
    "deleted project",
    "hired",
    "archived",
    "assigned",
    "handed over",
    "added channel",
    "approved",
    "rejected",
    "answered",
    "asked about",
    "dismissed",
    "rotated the registration token",
    "added AI provider",
    "removed AI provider",
    "set memory storage to",
    "moved memory to",
];

const FEED_LIMIT = 200;

const verbText = (verb: string) => (KNOWN_VERBS.includes(verb) ? getText(<Tlt id={`activities.verb.${verb.replace(/ /g, "_")}`} />) : verb);

const dayKey = (timestamp: number) => new Date(timestamp).toDateString();

const dayLabel = (timestamp: number) => {
    const today = new Date();
    const yesterday = new Date(today.getFullYear(), today.getMonth(), today.getDate() - 1);
    if (dayKey(timestamp) === today.toDateString()) return getText(<Tlt id="activities.day.today" />);
    if (dayKey(timestamp) === yesterday.toDateString()) return getText(<Tlt id="activities.day.yesterday" />);
    return formatDate(timestamp);
};

const clock = (timestamp: number) => {
    const date = new Date(timestamp);
    return `${String(date.getHours()).padStart(2, "0")}:${String(date.getMinutes()).padStart(2, "0")}`;
};

//-- `avatars`: the agents' pictures by id
export function ActivityFeedList({ avatars }: { avatars: Map<string, string> }) {
    const me = useStore((store) => store.me);
    const company = useStore((store) => store.company)!;
    const [filter, setFilter] = useState(ActivityFilter.ALL);
    const [agentId, setAgentId] = useState("");
    const [projectId, setProjectId] = useState("");
    const [feed, setFeed] = useState<ActivityFeed>();

    useEffect(() => {
        let current = true;
        (async () => {
            const result = await getAPI(ActivityApi).getFeed({ status: filter, agentId, projectId });
            current && result && setFeed(result);
        })();
        return () => {
            current = false;
        };
    }, [filter, agentId, projectId]);

    const filtered = filter !== ActivityFilter.ALL || !!agentId || !!projectId;
    const days = (feed?.items || []).reduce<ActivityFeedItem[][]>((groups, item) => {
        const last = groups[groups.length - 1];
        last && dayKey(last[0].createdAt) === dayKey(item.createdAt) ? last.push(item) : groups.push([item]);
        return groups;
    }, []);

    //-- the owner (or another member) acted: no agent, the actor is an email
    const who = (item: ActivityFeedItem) => {
        if (item.agentId) return { name: item.actor || "", initial: (item.actor || "?").charAt(0).toUpperCase(), cls: "av" };
        if (!item.actor) return { name: getText(<Tlt id="activities.system" />), initial: "·", cls: "av sys" };
        const mine = item.actor === (me?.user.email || company.ownerEmail);
        return { name: mine ? getText(<Tlt id="activities.you" />) : item.actor, initial: item.actor.charAt(0).toUpperCase(), cls: "av you" };
    };

    return (
        <div style={{ display: "flex", flexDirection: "column", gap: 14 }}>
            <div style={{ display: "flex", gap: 8, flexWrap: "wrap", alignItems: "center" }}>
                {FILTERS.map((id) => (
                    <button key={id} className={`chip ${filter === id ? "on" : ""}`} type="button" aria-pressed={filter === id} onClick={() => setFilter(id)}>
                        <Tlt id={`activities.filter.${id}`} />
                    </button>
                ))}
                <span style={{ flex: 1 }} />
                <label className="meta" htmlFor="fa"><Tlt id="activities.filter.agent" /></label>
                <select className="in" id="fa" value={agentId} onChange={(event) => setAgentId(event.target.value)}>
                    <option value="">{getText(<Tlt id="activities.filter.everyone" />)}</option>
                    {feed?.agents.map((agent) => <option key={agent.id} value={agent.id}>{agent.name}</option>)}
                </select>
                <label className="meta" htmlFor="fp"><Tlt id="activities.filter.project" /></label>
                <select className="in" id="fp" value={projectId} onChange={(event) => setProjectId(event.target.value)}>
                    <option value="">{getText(<Tlt id="activities.filter.allProjects" />)}</option>
                    {feed?.projects.map((project) => <option key={project.id} value={project.id}>{project.name}</option>)}
                </select>
            </div>
            {feed && (
                <div className="feed">
                    {!days.length && (
                        <p className="meta" style={{ margin: 0, padding: "16px 0" }}>
                            <Tlt id={filtered ? "activities.feed.noMatch" : "activities.feed.empty"} />
                        </p>
                    )}
                    {days.map((items) => (
                        <Fragment key={dayKey(items[0].createdAt)}>
                            <div className="day">{dayLabel(items[0].createdAt)}</div>
                            {items.map((item) => {
                                const actor = who(item);
                                return (
                                    <div key={item.id} className="ev">
                                        <span className="meta ev-t" style={{ width: 44 }}>{clock(item.createdAt)}</span>
                                        {item.agentId ? (
                                            <span className="ev-a">
                                                <AgentChatLink agent={{ id: item.agentId, name: actor.name, avatarUrl: avatars.get(item.agentId) }}>
                                                    <MemberAvatar agent={{ name: actor.name, avatarUrl: avatars.get(item.agentId) }} style={{ width: 26, height: 26, fontSize: 11 }} />
                                                </AgentChatLink>
                                            </span>
                                        ) : (
                                            <span className={`${actor.cls} ev-a`} style={{ width: 26, height: 26, fontSize: 11 }} aria-hidden="true">{actor.initial}</span>
                                        )}
                                        <span className="ev-x" style={{ flex: "1 1 320px", minWidth: 0 }}>
                                            {item.agentId ? (
                                                <AgentChatLink agent={{ id: item.agentId, name: actor.name, avatarUrl: avatars.get(item.agentId) }} style={{ display: "inline", fontWeight: 600 }}>{actor.name}</AgentChatLink>
                                            ) : (
                                                <span style={{ fontWeight: 600 }}>{actor.name}</span>
                                            )}{" "}
                                            <span style={{ color: "var(--ink-muted)" }}>{verbText(item.verb)}</span>{" "}
                                            {item.object && <span className="mono" style={{ fontSize: 12 }}>{item.object}</span>}
                                        </span>
                                        <span className="meta ev-p">{item.projectName || "—"}</span>
                                        <span className={`b ev-s ${STATUS_BADGE[item.status]}`}><span className="d" /><Tlt id={`activities.status.${item.status}`} /></span>
                                    </div>
                                );
                            })}
                        </Fragment>
                    ))}
                </div>
            )}
            {feed && feed.items.length >= FEED_LIMIT && <span className="meta"><Tlt id="activities.feed.limit" /></span>}
        </div>
    );
}
