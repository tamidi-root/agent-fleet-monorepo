import { getAPI } from "@clairejs/client";
import { getText, Tlt, useLanguage } from "@clairejs/react";
import { useNavigator } from "@clairejs/react-web";
import { useEffect, useState } from "react";
import { Icon } from "ui";

import { AgentApi, AgentChannelProvider, formatCents, percentOf, Role, TaskApi, type TeamAgent } from "common";

import lark from "../assets/connectors/lark.svg";
import slack from "../assets/connectors/slack.svg";
import telegram from "../assets/connectors/telegram.svg";

import { useChatPanel } from "../helpers/chat-panel";
import { useChatUnread } from "../helpers/chat-unread";
import { UnreadBadge } from "../components/unread-badge";
import { AgentAvatar, StatusBadge } from "../components/team-status";
import { Loading } from "../components/loading";
import { useIsOwner } from "../components/console-shell";
import { formatBudget } from "../components/projects-common";
import { notify } from "../helpers/notify";

import "./agents.css";

const ROLE_ORDER = [Role.PROJECT_MANAGER, Role.ENGINEER];
const LOGOS: Record<AgentChannelProvider, string> = { [AgentChannelProvider.SLACK]: slack, [AgentChannelProvider.LARK]: lark, [AgentChannelProvider.TELEGRAM]: telegram };

const matches = (agent: TeamAgent, query: string) =>
    !query || [agent.name, agent.projectName || "", ...agent.skills].some((value) => value.toLowerCase().includes(query));

//-- an agent's Message button, with the red count of its unread messages
function MessageButton({ agent, onOpen, label }: { agent: TeamAgent; onOpen: () => void; label: (data: Record<string, string>) => string }) {
    const unread = useChatUnread(agent.id);
    return (
        <span style={{ display: "inline-flex" }}>
            <button
                className="btn secondary"
                type="button"
                onClick={(event) => {
                    event.stopPropagation();
                    onOpen();
                }}
                aria-label={label({ name: agent.name, ...(unread && { count: String(unread) }) })}
                style={{ position: "relative", height: 28, padding: "0 10px", fontSize: 12, gap: 6 }}>
                <Icon name="message" size={14} />
                <Tlt id="team.list.message" />
                <UnreadBadge agentId={agent.id} />
            </button>
        </span>
    );
}

export default function AgentsPage() {
    const navigator = useNavigator();
    const { openChat } = useChatPanel();
    const [language] = useLanguage();
    const [agents, setAgents] = useState<TeamAgent[]>();
    const [search, setSearch] = useState("");
    const [continuing, setContinuing] = useState("");
    const owner = useIsOwner();

    const text = (id: string, data?: Record<string, string>) => getText(<Tlt id={id} data={data} />, language);

    const load = async () => {
        const result = await getAPI(AgentApi).listAgents();
        result && setAgents(result.agents);
    };

    useEffect(() => {
        load();
    }, []);

    //-- another attempt for the task the agent stopped at the spending cap
    const continueTask = async (agent: TeamAgent) => {
        if (!agent.cappedTaskId) return;
        setContinuing(agent.id);
        try {
            if (await getAPI(TaskApi).continueCapped(agent.cappedTaskId)) {
                notify({ message: text("team.list.spend.continued", { name: agent.name }), kind: "ok" });
                await load();
            }
        } finally {
            setContinuing("");
        }
    };

    const go = (path: string) => (event: React.MouseEvent) => {
        event.preventDefault();
        navigator.navigate(path);
    };

    if (!agents) {
        return <div className="pg-agents af-page" style={{ maxWidth: 1240 }}><Loading page /></div>;
    }

    const query = search.trim().toLowerCase();
    const secretary = agents.find((agent) => agent.role === Role.SECRETARY);
    //-- PMs first, then engineers; within a role, as the platform lists them: by join date
    const team = agents.filter((agent) => agent.role !== Role.SECRETARY).sort((a, b) => ROLE_ORDER.indexOf(a.role) - ROLE_ORDER.indexOf(b.role));
    const shownTeam = team.filter((agent) => matches(agent, query));
    const showSecretary = !secretary || matches(secretary, query);
    const roleLower = (role: Role) => text(`team.roleLower.${role}`);

    //-- the direct line to an agent: its chat
    const messageButton = (agent: TeamAgent) => <MessageButton agent={agent} onOpen={() => openChat(agent)} label={(data) => text(data.count ? "team.list.messageAgentUnread" : "team.list.messageAgent", data)} />;

    //-- one logo per kind of connected chat channel
    const channelIcons = (agent: TeamAgent) =>
        agent.channels.length ? (
            <span style={{ display: "inline-flex", gap: 6, alignItems: "center" }}>
                {agent.channels.map((provider) => {
                    const name = text(`team.detail.comms.provider.${provider}`);
                    return <img key={provider} src={LOGOS[provider]} width={18} height={18} alt={name} title={name} />;
                })}
            </span>
        ) : (
            <span style={{ color: "var(--ink-faint)" }}>—</span>
        );

    //-- this month's spend against the agent's monthly budget; a task stopped at the spending cap waits for the tenant owner
    const spend = (agent: TeamAgent) => {
        const pct = percentOf(agent.spendCents, agent.budgetCents);
        const level = agent.budgetCents && agent.spendCents >= agent.budgetCents ? "out" : pct >= 80 ? "hot" : "";
        return (
            <span style={{ display: "flex", flexDirection: "column", gap: 6, alignItems: "flex-start" }}>
                <span style={{ display: "flex", gap: 10, alignItems: "center" }}>
                    {agent.budgetCents > 0 && <span className="bar" style={{ width: 64 }}><i className={level} style={{ width: `${pct}%` }} /></span>}
                    <span className={`mono spend ${level}`} style={{ fontSize: 12, whiteSpace: "nowrap" }}>
                        {formatCents(agent.spendCents)} / {agent.budgetCents ? formatBudget(agent.budgetCents) : "—"}
                    </span>
                </span>
                {agent.cappedTaskId && (
                    <span style={{ display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap" }}>
                        <span className="b action" title={text("team.list.spend.cappedHelp")}><Tlt id="team.list.spend.capped" /></span>
                        {owner && (
                            <button
                                className="btn secondary"
                                type="button"
                                disabled={continuing === agent.id}
                                style={{ height: 26, padding: "0 8px", fontSize: 11 }}
                                aria-label={text("team.list.spend.continueAgent", { name: agent.name })}
                                onClick={(event) => {
                                    event.stopPropagation();
                                    continueTask(agent);
                                }}>
                                <Tlt id="team.list.spend.continue" />
                            </button>
                        )}
                    </span>
                )}
            </span>
        );
    };

    const assignment = (agent: TeamAgent) => {
        if (agent.projectName) return <>{agent.projectName}{agent.activity && <span className="meta"> · {agent.activity}</span>}</>;
        if (agent.inboxCount) return <span style={{ color: "var(--ink-faint)" }}><Tlt id="team.list.waiting" data={{ count: String(agent.inboxCount) }} /></span>;
        return <span style={{ color: "var(--ink-faint)" }}>—</span>;
    };

    return (
        <div className="pg-agents af-page" style={{ maxWidth: 1240, gap: 20 }}>
            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "flex-end", gap: 16, flexWrap: "wrap" }}>
                <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
                    <span className="lbl"><Tlt id="team.list.label" /></span>
                    <h1 className="mono" style={{ margin: 0, fontSize: 26, lineHeight: "32px", fontWeight: 500, letterSpacing: "-0.01em" }}><Tlt id="team.list.title" /></h1>
                </div>
                <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
                    {secretary ? (
                        <span title={text("team.list.secretaryTaken")}>
                            <button className="btn secondary" type="button" disabled aria-disabled="true" style={{ height: 40 }}><Tlt id="team.list.hireSecretary" /></button>
                        </span>
                    ) : (
                        <a className="btn secondary" href="/team/hire-secretary" onClick={go("/team/hire-secretary")} style={{ height: 40 }}><Tlt id="team.list.hireSecretary" /></a>
                    )}
                    <a className="btn primary" href="/team/hire" onClick={go("/team/hire")} style={{ height: 40 }}><Tlt id="team.list.hireAgent" /></a>
                </div>
            </div>

            <div style={{ display: "flex", justifyContent: "space-between", gap: 12, flexWrap: "wrap", alignItems: "center" }}>
                <label className="af-search" style={{ width: 320, maxWidth: "100%" }}>
                    <Icon name="search" size={15} color="var(--ink-muted)" />
                    <span className="sr-only"><Tlt id="team.list.searchLabel" /></span>
                    <input value={search} onChange={(event) => setSearch(event.target.value)} placeholder={text("team.list.search")} />
                </label>
            </div>

            <div>
                {secretary && showSecretary && (
                    <div
                        className="seccard"
                        style={{ display: "flex", alignItems: "center", gap: 16, flexWrap: "wrap", padding: "16px 18px", marginBottom: 16, background: "var(--bg-200)", border: "1px solid var(--line-100)", borderLeft: "2px solid var(--cyan)", borderRadius: 4, color: "var(--ink)" }}>
                        <div style={{ flex: "1 1 240px", minWidth: 0 }}>
                            <a className="agent-link" href={`/team/${secretary.id}`} onClick={go(`/team/${secretary.id}`)} style={{ display: "inline-flex", maxWidth: "100%", gap: 16, alignItems: "center" }}>
                                <AgentAvatar name={secretary.name} role={Role.SECRETARY} status={secretary.status} size={80} src={secretary.avatarUrl} />
                                <span style={{ display: "flex", flexDirection: "column", gap: 8 }}>
                                    <span style={{ display: "flex", gap: 10, alignItems: "center", flexWrap: "wrap" }}>
                                        <span className="agent-name" style={{ fontWeight: 600, fontSize: 15 }}>{secretary.name}</span>
                                        <span className="b equip"><Tlt id="team.role.SECRETARY" /></span>
                                        <StatusBadge status={secretary.status} />
                                    </span>
                                    {secretary.computerName && secretary.channels.length > 0 && channelIcons(secretary)}
                                </span>
                            </a>
                        </div>
                        <div style={{ display: "flex", gap: 24, alignItems: "center" }}>
                            {spend(secretary)}
                            {!secretary.computerName && (
                                <button className="btn secondary" type="button" style={{ height: 28, padding: "0 10px", fontSize: 12 }} onClick={() => navigator.navigate(`/team/${secretary.id}?edit=computer`)}>
                                    <Tlt id="team.list.giveComputer" />
                                </button>
                            )}
                            {messageButton(secretary)}
                        </div>
                    </div>
                )}

                {!secretary && (
                    <div style={{ display: "flex", alignItems: "center", gap: 16, flexWrap: "wrap", padding: "16px 18px", marginBottom: 16, background: "var(--bg-200)", border: "1px dashed var(--line-200)", borderLeft: "2px solid var(--cyan)", borderRadius: 4 }}>
                        <span aria-hidden="true" style={{ width: 80, height: 80, border: "1px dashed var(--line-200)", borderRadius: 2, display: "flex", alignItems: "center", justifyContent: "center", color: "var(--ink-faint)" }}>
                            <Icon name="user" size={20} />
                        </span>
                        <div style={{ flex: "1 1 240px", minWidth: 0, display: "flex", flexDirection: "column", gap: 2 }}>
                            <span style={{ fontWeight: 600, fontSize: 15 }}><Tlt id="team.list.noSecretary" /></span>
                            <span className="meta"><Tlt id="team.list.noSecretaryMeta" /></span>
                        </div>
                        <a className="btn secondary" href="/team/hire-secretary" onClick={go("/team/hire-secretary")} style={{ height: 32, fontSize: 12 }}><Tlt id="team.list.hireSecretaryShort" /></a>
                    </div>
                )}

                <div style={{ border: "1px solid var(--line-100)", borderRadius: 4, overflowX: "auto", background: "var(--bg-100)" }}>
                    <table>
                        <thead>
                            <tr>
                                <th scope="col"><Tlt id="team.list.col.agent" /></th>
                                <th scope="col"><Tlt id="team.list.col.status" /></th>
                                <th scope="col"><Tlt id="team.list.col.channels" /></th>
                                <th scope="col"><Tlt id="team.list.col.assignment" /></th>
                                <th scope="col"><Tlt id="team.list.col.spend" /></th>
                                <th scope="col"><span className="sr-only"><Tlt id="team.list.col.message" /></span></th>
                            </tr>
                        </thead>
                        <tbody>
                            {shownTeam.map((agent) => (
                                <tr key={agent.id}>
                                    <td>
                                        <a className="agent-link" href={`/team/${agent.id}`} onClick={go(`/team/${agent.id}`)} style={{ display: "flex", gap: 12, alignItems: "center" }}>
                                            <AgentAvatar name={agent.name} role={agent.role} status={agent.status} size={64} src={agent.avatarUrl} />
                                            <span>
                                                <span className="agent-name" style={{ display: "block", fontWeight: 600, fontSize: 14 }}>{agent.name}</span>
                                                <span className="meta">{roleLower(agent.role)}</span>
                                            </span>
                                        </a>
                                    </td>
                                    <td><StatusBadge status={agent.status} /></td>
                                    <td>
                                        {agent.computerName ? channelIcons(agent) : (
                                            <button
                                                className="btn secondary"
                                                type="button"
                                                style={{ height: 28, padding: "0 10px", fontSize: 12 }}
                                                onClick={(event) => {
                                                    event.stopPropagation();
                                                    navigator.navigate(`/team/${agent.id}?edit=computer`);
                                                }}>
                                                <Tlt id="team.list.giveComputer" />
                                            </button>
                                        )}
                                    </td>
                                    <td>{assignment(agent)}</td>
                                    <td>{spend(agent)}</td>
                                    <td style={{ textAlign: "right" }}>{messageButton(agent)}</td>
                                </tr>
                            ))}
                            {!shownTeam.length && (
                                <tr className="empty">
                                    <td colSpan={6} style={{ padding: "28px 16px", color: "var(--ink-faint)", textAlign: "center" }}>
                                        {team.length ? <Tlt id="team.list.noMatch" data={{ query: search.trim() }} /> : <Tlt id="team.list.empty" />}
                                    </td>
                                </tr>
                            )}
                        </tbody>
                    </table>
                </div>
            </div>
        </div>
    );
}
