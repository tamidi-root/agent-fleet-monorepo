import { getAPI } from "@clairejs/client";
import { getText, Tlt, useLanguage } from "@clairejs/react";
import { useNavigator } from "@clairejs/react-web";
import { useEffect, useState } from "react";

import { AgentApi, AgentStatus, formatCents, Role, type TeamAgent } from "common";

import { AgentAvatar, StatusBadge } from "../components/team-status";

import "./agents.css";

//-- what the agent is doing, or what its state means
const nowText = (agent: TeamAgent, text: (id: string, data?: Record<string, string>) => string) => {
    if (agent.activity) return agent.activity;
    if (agent.status === AgentStatus.NO_COMPUTER && agent.inboxCount) return text("team.now.NO_COMPUTER_QUEUED", { count: String(agent.inboxCount) });
    if (agent.status === AgentStatus.SLEEPING && agent.role === Role.SECRETARY) return text("team.now.SLEEPING_SECRETARY");
    return text(`team.now.${agent.status}`);
};

const matches = (agent: TeamAgent, query: string) =>
    !query || [agent.name, agent.projectName || "", ...agent.skills].some((value) => value.toLowerCase().includes(query));

export default function AgentsPage() {
    const navigator = useNavigator();
    const [language] = useLanguage();
    const [agents, setAgents] = useState<TeamAgent[]>();
    const [search, setSearch] = useState("");
    const [selectedId, setSelectedId] = useState("");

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
        return <div className="pg-agents af-page" style={{ maxWidth: 1240 }}><span className="meta">…</span></div>;
    }

    const query = search.trim().toLowerCase();
    const secretary = agents.find((agent) => agent.role === Role.SECRETARY);
    const team = agents.filter((agent) => agent.role !== Role.SECRETARY);
    const shownTeam = team.filter((agent) => matches(agent, query));
    const showSecretary = !secretary || matches(secretary, query);
    const selected = agents.find((agent) => agent.id === selectedId);
    const pick = (id: string) => setSelectedId(selectedId === id ? "" : id);
    const roleLower = (role: Role) => text(`team.roleLower.${role}`);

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

            <div style={{ display: "flex", flexWrap: "wrap", gap: 24, alignItems: "flex-start" }}>
                <div style={{ flex: "999 1 560px", minWidth: 0 }}>
                    {secretary && showSecretary && (
                        <div
                            role="button"
                            tabIndex={0}
                            aria-label={`${secretary.name}, ${roleLower(Role.SECRETARY)}`}
                            aria-pressed={selectedId === secretary.id}
                            onClick={() => pick(secretary.id)}
                            onKeyDown={(event) => (event.key === "Enter" || event.key === " ") && (event.preventDefault(), pick(secretary.id))}
                            className={`seccard ${selectedId === secretary.id ? "sel" : ""}`}
                            style={{ cursor: "pointer", display: "flex", alignItems: "center", gap: 16, flexWrap: "wrap", padding: "16px 18px", marginBottom: 16, background: "var(--bg-200)", border: "1px solid var(--line-100)", borderLeft: "2px solid var(--cyan)", borderRadius: 4, color: "var(--ink)" }}>
                            <AgentAvatar name={secretary.name} role={Role.SECRETARY} status={secretary.status} size={44} src={secretary.avatarUrl} />
                            <div style={{ flex: "1 1 240px", minWidth: 0, display: "flex", flexDirection: "column", gap: 2 }}>
                                <div style={{ display: "flex", gap: 10, alignItems: "center", flexWrap: "wrap" }}>
                                    <span style={{ fontWeight: 600, fontSize: 15 }}>{secretary.name}</span>
                                    <span className="b equip"><Tlt id="team.role.SECRETARY" /></span>
                                    <StatusBadge status={secretary.status} />
                                </div>
                            </div>
                            <div style={{ display: "flex", gap: 24, alignItems: "center" }}>
                                <div style={{ display: "flex", flexDirection: "column" }}>
                                    <span className="meta"><Tlt id="team.list.computer" /></span>
                                    {secretary.computerName ? (
                                        <span className="mono" style={{ fontSize: 12 }}>{secretary.computerName}</span>
                                    ) : (
                                        <span className="mono" style={{ fontSize: 12, color: "var(--ink-faint)" }}><Tlt id="team.none" /></span>
                                    )}
                                </div>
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
                                </tr>
                            </thead>
                            <tbody>
                                {shownTeam.map((agent) => (
                                    <tr key={agent.id} className={selectedId === agent.id ? "sel" : ""} onClick={() => pick(agent.id)} style={{ cursor: "pointer" }}>
                                        <td>
                                            <div style={{ display: "flex", gap: 12, alignItems: "center" }}>
                                                <AgentAvatar name={agent.name} role={agent.role} status={agent.status} size={32} src={agent.avatarUrl} />
                                                <div>
                                                    <div style={{ fontWeight: 600, fontSize: 14 }}>{agent.name}</div>
                                                    <div className="meta">{roleLower(agent.role)}</div>
                                                </div>
                                            </div>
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
                                    </tr>
                                ))}
                                {!shownTeam.length && (
                                    <tr className="empty">
                                        <td colSpan={4} style={{ padding: "28px 16px", color: "var(--ink-faint)", textAlign: "center" }}>
                                            {team.length ? <Tlt id="team.list.noMatch" data={{ query: search.trim() }} /> : <Tlt id="team.list.empty" />}
                                        </td>
                                    </tr>
                                )}
                            </tbody>
                        </table>
                    </div>
                </div>

                <section aria-label={text("team.list.summary")} style={{ flex: "1 1 320px", minWidth: 0, background: "var(--bg-200)", border: "1px solid var(--line-100)", borderRadius: 4, padding: 24 }}>
                    {!selected ? (
                        <div style={{ minHeight: 320, display: "flex", flexDirection: "column", alignItems: "center", justifyContent: "center", gap: 12, textAlign: "center" }}>
                            <span style={{ width: 48, height: 48, border: "1px dashed var(--line-200)", borderRadius: 2, display: "flex", alignItems: "center", justifyContent: "center", color: "var(--ink-faint)" }} aria-hidden="true">
                                <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5"><circle cx="12" cy="8" r="3.5" /><path d="M5 20v-1a7 7 0 0 1 14 0v1" /></svg>
                            </span>
                            <span className="mono" style={{ fontSize: 14, color: "var(--ink)" }}><Tlt id="team.list.noSelection" /></span>
                            <span className="meta" style={{ maxWidth: 240 }}><Tlt id="team.list.noSelectionMeta" /></span>
                        </div>
                    ) : (
                        <div style={{ display: "flex", flexDirection: "column", gap: 20 }}>
                            <div style={{ display: "flex", gap: 14, alignItems: "center" }}>
                                <AgentAvatar name={selected.name} role={selected.role} status={selected.status} size={48} src={selected.avatarUrl} />
                                <div style={{ flex: 1, minWidth: 0 }}>
                                    <div style={{ display: "flex", gap: 10, alignItems: "center", flexWrap: "wrap" }}>
                                        <h2 className="mono" style={{ margin: 0, fontSize: 17, lineHeight: "24px", fontWeight: 500 }}>{selected.name}</h2>
                                        <StatusBadge status={selected.status} />
                                    </div>
                                    <div className="meta">{roleLower(selected.role)}</div>
                                </div>
                            </div>
                            <p style={{ margin: 0, fontSize: 13, lineHeight: "20px", color: "var(--ink-muted)" }}>{nowText(selected, text)}</p>
                            <div style={{ display: "flex", flexDirection: "column", gap: 10, paddingTop: 16, borderTop: "1px solid var(--line-100)" }}>
                                <div className="kv"><span><Tlt id="team.list.computer" /></span><span className="mono" style={{ fontSize: 12 }}>{selected.computerName || <Tlt id="team.none" />}</span></div>
                                <div className="kv"><span><Tlt id="team.list.email" /></span><span className="mono" style={{ fontSize: 12, overflowWrap: "anywhere", textAlign: "right" }}>{selected.email}</span></div>
                                <div className="kv"><span><Tlt id="team.list.thisMonth" /></span><span className="mono" style={{ fontSize: 12 }}>{formatCents(selected.spendCents)} / {formatCents(selected.budgetCents)}</span></div>
                            </div>
                            <div style={{ display: "flex", flexDirection: "column", gap: 10, paddingTop: 16, borderTop: "1px solid var(--line-100)" }}>
                                <span className="lbl"><Tlt id="team.list.skills" /></span>
                                <div style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
                                    {selected.skills.map((skillId) => <span key={skillId} className="chip">{skillId}</span>)}
                                </div>
                            </div>
                            <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
                                <a className="btn secondary" href={`/team/${selected.id}`} onClick={go(`/team/${selected.id}`)} style={{ height: 40 }}><Tlt id="team.list.viewDetail" /></a>
                                <span title={text("team.messageSoon")} style={{ display: "flex" }}>
                                    <button className="btn secondary" type="button" disabled style={{ height: 40, flex: 1 }}>
                                        <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5" aria-hidden="true"><path d="M4 5h16v11H9l-5 4z" /></svg>
                                        <Tlt id="team.list.sendMessage" />
                                    </button>
                                </span>
                            </div>
                        </div>
                    )}
                </section>
            </div>
        </div>
    );
}
