import { getAPI } from "@clairejs/client";
import { getText, Tlt, useLanguage } from "@clairejs/react";
import { useNavigator } from "@clairejs/react-web";
import { useEffect, useState } from "react";

import { AgentApi, Role, type TeamAgent } from "common";

import { AgentAvatar, StatusBadge } from "../components/team-status";
import { Loading } from "../components/loading";

import "./agents.css";

const matches = (agent: TeamAgent, query: string) =>
    !query || [agent.name, agent.projectName || "", ...agent.skills].some((value) => value.toLowerCase().includes(query));

export default function AgentsPage() {
    const navigator = useNavigator();
    const [language] = useLanguage();
    const [agents, setAgents] = useState<TeamAgent[]>();
    const [search, setSearch] = useState("");

    const text = (id: string, data?: Record<string, string>) => getText(<Tlt id={id} data={data} />, language);

    useEffect(() => {
        (async () => {
            const result = await getAPI(AgentApi).listAgents();
            result && setAgents(result.agents);
        })();
    }, []);

    const go = (path: string) => (event: React.MouseEvent) => {
        event.preventDefault();
        navigator.navigate(path);
    };

    if (!agents) {
        return <div className="pg-agents af-page" style={{ maxWidth: 1240 }}><Loading page /></div>;
    }

    const query = search.trim().toLowerCase();
    const secretary = agents.find((agent) => agent.role === Role.SECRETARY);
    const team = agents.filter((agent) => agent.role !== Role.SECRETARY);
    const shownTeam = team.filter((agent) => matches(agent, query));
    const showSecretary = !secretary || matches(secretary, query);
    const roleLower = (role: Role) => text(`team.roleLower.${role}`);

    //-- the direct line to an agent (not built yet)
    const messageButton = (agent: TeamAgent) => (
        <span title={text("team.messageSoon")} style={{ display: "inline-flex" }}>
            <button className="btn secondary" type="button" disabled aria-label={text("team.list.messageAgent", { name: agent.name })} style={{ height: 28, padding: "0 10px", fontSize: 12, gap: 6 }}>
                <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5" aria-hidden="true"><path d="M4 5h16v11H9l-5 4z" /></svg>
                <Tlt id="team.list.message" />
            </button>
        </span>
    );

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
                <label style={{ display: "flex", alignItems: "center", gap: 8, height: 36, padding: "0 12px", background: "var(--bg-300)", border: "1px solid var(--line-200)", borderRadius: 4, minWidth: 240 }}>
                    <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="var(--ink-muted)" strokeWidth="1.5" aria-hidden="true"><circle cx="11" cy="11" r="7" /><path d="M20 20l-4-4" /></svg>
                    <span className="sr-only"><Tlt id="team.list.searchLabel" /></span>
                    <input value={search} onChange={(event) => setSearch(event.target.value)} placeholder={text("team.list.search")} style={{ flex: 1, minWidth: 0, background: "transparent", border: 0, outline: "none", color: "var(--ink)", font: '400 13px "JetBrains Mono", monospace' }} />
                </label>
            </div>

            <div>
                {secretary && showSecretary && (
                    <div
                        className="seccard"
                        style={{ display: "flex", alignItems: "center", gap: 16, flexWrap: "wrap", padding: "16px 18px", marginBottom: 16, background: "var(--bg-200)", border: "1px solid var(--line-100)", borderLeft: "2px solid var(--cyan)", borderRadius: 4, color: "var(--ink)" }}>
                        <a className="agent-link" href={`/team/${secretary.id}`} onClick={go(`/team/${secretary.id}`)} style={{ flex: "1 1 240px", minWidth: 0, display: "flex", gap: 16, alignItems: "center" }}>
                            <AgentAvatar name={secretary.name} role={Role.SECRETARY} status={secretary.status} size={44} src={secretary.avatarUrl} />
                            <span style={{ display: "flex", gap: 10, alignItems: "center", flexWrap: "wrap" }}>
                                <span className="agent-name" style={{ fontWeight: 600, fontSize: 15 }}>{secretary.name}</span>
                                <span className="b equip"><Tlt id="team.role.SECRETARY" /></span>
                                <StatusBadge status={secretary.status} />
                            </span>
                        </a>
                        <div style={{ display: "flex", gap: 24, alignItems: "center" }}>
                            <div style={{ display: "flex", flexDirection: "column" }}>
                                <span className="meta"><Tlt id="team.list.computer" /></span>
                                {secretary.computerName ? (
                                    <span className="mono" style={{ fontSize: 12 }}>{secretary.computerName}</span>
                                ) : (
                                    <span className="mono" style={{ fontSize: 12, color: "var(--ink-faint)" }}><Tlt id="team.none" /></span>
                                )}
                            </div>
                            {messageButton(secretary)}
                        </div>
                    </div>
                )}

                {!secretary && (
                    <div style={{ display: "flex", alignItems: "center", gap: 16, flexWrap: "wrap", padding: "16px 18px", marginBottom: 16, background: "var(--bg-200)", border: "1px dashed var(--line-200)", borderLeft: "2px solid var(--cyan)", borderRadius: 4 }}>
                        <span aria-hidden="true" style={{ width: 44, height: 44, border: "1px dashed var(--line-200)", borderRadius: 2, display: "flex", alignItems: "center", justifyContent: "center", color: "var(--ink-faint)" }}>
                            <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5"><circle cx="12" cy="8" r="3.5" /><path d="M5 20v-1a7 7 0 0 1 14 0v1" /></svg>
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
                                <th scope="col"><Tlt id="team.list.col.computer" /></th>
                                <th scope="col"><Tlt id="team.list.col.assignment" /></th>
                                <th scope="col"><span className="sr-only"><Tlt id="team.list.col.message" /></span></th>
                            </tr>
                        </thead>
                        <tbody>
                            {shownTeam.map((agent) => (
                                <tr key={agent.id}>
                                    <td>
                                        <a className="agent-link" href={`/team/${agent.id}`} onClick={go(`/team/${agent.id}`)} style={{ display: "flex", gap: 12, alignItems: "center" }}>
                                            <AgentAvatar name={agent.name} role={agent.role} status={agent.status} size={32} src={agent.avatarUrl} />
                                            <span>
                                                <span className="agent-name" style={{ display: "block", fontWeight: 600, fontSize: 14 }}>{agent.name}</span>
                                                <span className="meta">{roleLower(agent.role)}</span>
                                            </span>
                                        </a>
                                    </td>
                                    <td><StatusBadge status={agent.status} /></td>
                                    <td className="mono" style={{ fontSize: 12 }}>
                                        {agent.computerName || (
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
                                    <td style={{ textAlign: "right" }}>{messageButton(agent)}</td>
                                </tr>
                            ))}
                            {!shownTeam.length && (
                                <tr className="empty">
                                    <td colSpan={5} style={{ padding: "28px 16px", color: "var(--ink-faint)", textAlign: "center" }}>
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
