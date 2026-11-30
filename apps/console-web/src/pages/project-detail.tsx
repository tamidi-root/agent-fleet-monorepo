import { getAPI } from "@clairejs/client";
import { getText, Tlt } from "@clairejs/react";
import { useNavigator } from "@clairejs/react-web";
import { useCallback, useEffect, useState } from "react";

import {
    ChannelProvider,
    ChannelStatus,
    formatCents,
    formatDate,
    GOAL_MAX,
    KnowledgeKind,
    percentOf,
    ProjectApi,
    type ProjectAgent,
    type ProjectDetail,
    ProjectStatus,
} from "common";

import { useReloadCompany } from "../components/console-shell";
import { AgentBadge, Ago, cancelClick, formatBudget, initial, ProjectBadge, skillText, Toggle } from "../components/projects-common";
import { AddMemberDialog, ChannelDialog, ConfirmDialog, KnowledgeDialog, UnassignDialog } from "../components/projects-dialogs";
import { notify } from "../helpers/notify";
import { type ChannelView, type KnowledgeView, type ProjectView, readProject, sealGoal } from "../helpers/project-content";

import "./project-detail.css";

const TABS = ["overview", "knowledge", "settings"] as const;
type Tab = (typeof TABS)[number];

const K_FILTERS = ["all", KnowledgeKind.GUIDELINE, KnowledgeKind.ASSET, KnowledgeKind.REFERENCE] as const;

const KNOWLEDGE_ICON: Record<KnowledgeKind, string> = {
    [KnowledgeKind.GUIDELINE]: "M6 3h9l3 3v15H6zM9 10h6M9 14h6M9 18h4",
    [KnowledgeKind.ASSET]: "M4 5h16v14H4zM4 15l5-5 4 4 3-3 4 4",
    [KnowledgeKind.REFERENCE]: "M5 4h14v16H5zM9 4v16",
};
const LINK_ICON = "M10 14a4 4 0 0 0 6 0l3-3a4 4 0 0 0-6-6l-1 1M14 10a4 4 0 0 0-6 0l-3 3a4 4 0 0 0 6 6l1-1";

const CHANNEL_ICON: Record<ChannelProvider, string> = {
    [ChannelProvider.GITHUB]: "M6 3v12M18 9v12M6 15a3 3 0 1 0 0 6 3 3 0 0 0 0-6zM18 3a3 3 0 1 0 0 6 3 3 0 0 0 0-6zM6 15c0-4 12-2 12-6",
    [ChannelProvider.AZURE_DEVOPS]: "M6 3v12M18 9v12M6 15a3 3 0 1 0 0 6 3 3 0 0 0 0-6zM18 3a3 3 0 1 0 0 6 3 3 0 0 0 0-6zM6 15c0-4 12-2 12-6",
    [ChannelProvider.SLACK]: "M9 4v16M15 4v16M4 9h16M4 15h16",
    [ChannelProvider.GOOGLE_CHAT]: "M4 5h16v11H9l-5 4z",
};

const CHANNEL_STATUS_CLASS: Record<ChannelStatus, string> = {
    [ChannelStatus.CONNECTED]: "okb",
    [ChannelStatus.PENDING]: "idle",
    [ChannelStatus.NEEDS_APPROVAL]: "off",
    [ChannelStatus.ERROR]: "off",
};

const channelMeta = (channel: ChannelView) => {
    const settings = channel.settings;
    if (!settings) return <Tlt id="projects.unreadable" />;
    switch (settings.channelType) {
        case ChannelProvider.SLACK:
            return [settings.channelConfiguration.channel, settings.channelConfiguration.workspace].filter(Boolean).join(" · ");
        case ChannelProvider.GOOGLE_CHAT:
            return [settings.channelConfiguration.spaceName, settings.channelConfiguration.spaceLink].filter(Boolean).join(" · ");
        case ChannelProvider.GITHUB:
            return [settings.channelConfiguration.repository, settings.channelConfiguration.branch].join(" · ");
        case ChannelProvider.AZURE_DEVOPS:
            return [settings.channelConfiguration.organization, settings.channelConfiguration.project, settings.channelConfiguration.repository].filter(Boolean).join(" · ");
    }
};

const isLink = (value?: string) => !!value && /^https?:\/\//i.test(value.trim());

//-- "$80" or "80" or "1,200.50" → cents; empty → 0 (no budget); invalid → undefined
const parseDollars = (value: string) => {
    const text = value.replace(/[$,\s]/g, "");
    if (!text) return 0;
    const dollars = Number(text);
    return Number.isFinite(dollars) && dollars >= 0 ? Math.round(dollars * 100) : undefined;
};

const iconBox = { background: "var(--bg-300)", borderColor: "var(--line-100)", color: "var(--ink-muted)" } as const;
const rowLabel = { display: "flex", gap: 12, alignItems: "center", flex: "1 1 260px", minWidth: 0, color: "var(--ink)", fontFamily: "Inter, sans-serif", fontSize: 13 } as const;
const settingLabel = { color: "var(--ink-muted)", fontFamily: "Inter, sans-serif", fontSize: 13 } as const;

type Dialog =
    | { kind: "unassign"; who: ProjectAgent }
    | { kind: "members" }
    | { kind: "knowledge"; item?: KnowledgeView }
    | { kind: "channel"; channel?: ChannelView }
    | { kind: "removeKnowledge"; item: KnowledgeView }
    | { kind: "removeChannel"; channel: ChannelView }
    | { kind: "pause" };

export default function ProjectDetailPage() {
    const navigator = useNavigator();
    const reloadCompany = useReloadCompany();
    const id = String(navigator.getParams().id || "");
    const [project, setProject] = useState<ProjectView | null>();
    const [agents, setAgents] = useState<ProjectAgent[]>([]);
    const [tab, setTab] = useState<Tab>("overview");
    const [dialog, setDialog] = useState<Dialog>();
    const [menu, setMenu] = useState("");
    const [kFilter, setKFilter] = useState<(typeof K_FILTERS)[number]>("all");
    const [editing, setEditing] = useState(false);
    const [dName, setDName] = useState("");
    const [dGoal, setDGoal] = useState("");
    const [bEditing, setBEditing] = useState(false);
    const [dBudget, setDBudget] = useState("");
    const [dAsk, setDAsk] = useState(false);
    const [dTwo, setDTwo] = useState(false);

    const loadAgents = useCallback(async () => setAgents((await getAPI(ProjectApi).listAgents())?.agents || []), []);

    useEffect(() => {
        (async () => {
            const [detail] = await Promise.all([getAPI(ProjectApi).getProject(id).catch(() => undefined), loadAgents()]);
            setProject(detail ? await readProject(detail) : null);
        })();
    }, [id]);

    //-- close the ⋯ menu on any outside click
    useEffect(() => {
        if (!menu) return;
        const close = () => setMenu("");
        window.addEventListener("click", close);
        return () => window.removeEventListener("click", close);
    }, [menu]);

    const closeDialog = useCallback(() => setDialog(undefined), []);
    const go = (path: string) => cancelClick(() => navigator.navigate(path));

    if (project === undefined) {
        return <div className="pg-project-detail af-page" />;
    }

    if (project === null) {
        return (
            <div className="pg-project-detail af-page">
                <span className="lbl"><a href="/projects" onClick={go("/projects")} style={{ color: "var(--ink-muted)", textDecoration: "none" }}><Tlt id="projects.list.title" /></a></span>
                <p className="help"><Tlt id="projects.detail.notFound" /></p>
            </div>
        );
    }

    //-- every change returns the project as stored: decrypt it again
    const show = async (detail: ProjectDetail) => setProject(await readProject(detail));

    const done = async (detail: ProjectDetail, membersChanged = false) => {
        await show(detail);
        setDialog(undefined);
        if (membersChanged) {
            loadAgents();
            reloadCompany();
        }
    };

    const saveProject = async () => {
        const name = dName.trim();
        if (!name) return;
        const detail = await getAPI(ProjectApi).updateProject(project.id, { name, goal: await sealGoal(project.id, dGoal) });
        if (detail) {
            await show(detail);
            setEditing(false);
        }
    };

    const saveBudget = async () => {
        const budgetCents = parseDollars(dBudget);
        if (budgetCents === undefined) {
            notify({ message: getText(<Tlt id="projects.settings.badBudget" />), kind: "error" });
            return;
        }
        const detail = await getAPI(ProjectApi).updateSettings(project.id, { budgetCents, askBeforeDeploy: dAsk, twoReviewers: dTwo });
        if (detail) {
            await show(detail);
            setBEditing(false);
        }
    };

    const removeKnowledge = async (item: KnowledgeView) => {
        const detail = await getAPI(ProjectApi).removeKnowledge(project.id, item.id);
        if (detail) {
            await show(detail);
            setDialog(undefined);
            notify({ message: getText(<Tlt id="projects.knowledge.removed" data={{ name: item.name }} />), kind: "ok" });
        }
    };

    const removeChannel = async (channel: ChannelView) => {
        const detail = await getAPI(ProjectApi).removeChannel(project.id, channel.id);
        if (detail) {
            await show(detail);
            setDialog(undefined);
            notify({ message: getText(<Tlt id="projects.channel.removed" data={{ name: getText(<Tlt id={`projects.channel.types.${channel.channelType}`} />) }} />), kind: "ok" });
        }
    };

    const setPaused = async (paused: boolean) => {
        const detail = await getAPI(ProjectApi).updateStatus(project.id, { paused });
        if (detail) {
            await show(detail);
            setDialog(undefined);
            notify({ message: getText(<Tlt id={paused ? "projects.pause.done" : "projects.resume.done"} data={{ name: detail.name }} />), kind: "ok" });
        }
    };

    const paused = project.status === ProjectStatus.PAUSED;
    const spendPct = percentOf(project.spendCents, project.budgetCents);
    const hot = spendPct >= 80;
    const knowledge = project.knowledge.filter((item) => kFilter === "all" || item.kind === kFilter);

    return (
        <div className="pg-project-detail af-page">
            <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
                <span className="lbl"><a href="/projects" onClick={go("/projects")} style={{ color: "var(--ink-muted)", textDecoration: "none" }}><Tlt id="projects.list.title" /></a> / {project.name}</span>
                <div style={{ display: "flex", gap: 12, alignItems: "center", flexWrap: "wrap" }}>
                    <h1 className="mono" style={{ margin: 0, fontSize: 26, lineHeight: "32px", fontWeight: 500, letterSpacing: "-0.01em" }}>{project.name}</h1>
                    <ProjectBadge status={project.status} />
                </div>
            </div>

            <div>
                <div className="tabs" role="tablist" aria-label={getText(<Tlt id="projects.detail.tabs" />)}>
                    {TABS.map((value) => (
                        <button key={value} type="button" role="tab" className={`tab ${value === tab ? "sel" : ""}`} aria-selected={value === tab} onClick={() => setTab(value)}>
                            <Tlt id={`projects.detail.tab.${value}`} />
                        </button>
                    ))}
                </div>
                <div role="tabpanel" style={{ paddingTop: 20 }}>
                    {tab === "overview" && (
                        <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(360px, 1fr))", gap: 20, alignItems: "start" }}>
                            <section className="panel" aria-labelledby="d1">
                                <div className="ph">
                                    <h2 id="d1" className="lbl" style={{ margin: 0 }}><Tlt id="projects.detail.project" /></h2>
                                    {!editing ? (
                                        <button className="btn ghost" type="button" onClick={() => { setDName(project.name); setDGoal(project.goal || ""); setEditing(true); }}><Tlt id="projects.edit" /></button>
                                    ) : (
                                        <div style={{ display: "flex", gap: 8 }}>
                                            <button className="btn ghost" type="button" onClick={() => setEditing(false)}><Tlt id="projects.cancel" /></button>
                                            <button className="btn primary" type="button" onClick={saveProject} disabled={!dName.trim()}><Tlt id="projects.save" /></button>
                                        </div>
                                    )}
                                </div>
                                <div className="kv"><span><Tlt id="projects.detail.id" /></span><span className="mono" style={{ fontSize: 12 }}>{project.id}</span></div>
                                <div className="kv">
                                    <label htmlFor="en"><Tlt id="projects.detail.name" /></label>
                                    {!editing ? (
                                        <span>{project.name}</span>
                                    ) : (
                                        <input className="fin" id="en" value={dName} autoFocus onChange={(event) => setDName(event.target.value)} onKeyDown={(event) => event.key === "Enter" && saveProject()} style={{ width: 240, textAlign: "right" }} />
                                    )}
                                </div>
                                <div className="kv" style={{ alignItems: "flex-start" }}>
                                    <label htmlFor="ed"><Tlt id="projects.detail.description" /></label>
                                    {!editing ? (
                                        <span style={{ maxWidth: 340, textAlign: "right", color: "var(--ink)", whiteSpace: "pre-line" }}>{project.unreadableGoal ? <Tlt id="projects.unreadable" /> : project.goal || "—"}</span>
                                    ) : (
                                        <textarea className="fin" id="ed" value={dGoal} maxLength={GOAL_MAX} onChange={(event) => setDGoal(event.target.value)} style={{ width: 340, textAlign: "right" }} />
                                    )}
                                </div>
                                <div className="kv"><span><Tlt id="projects.detail.created" /></span><span className="mono" style={{ fontSize: 12 }}>{formatDate(project.createdAt)}</span></div>
                            </section>

                            <section className="panel" aria-labelledby="d2">
                                <div className="ph">
                                    <h2 id="d2" className="lbl" style={{ margin: 0 }}><Tlt id="projects.detail.team" /></h2>
                                    <button className="btn ghost" type="button" aria-haspopup="dialog" onClick={() => setDialog({ kind: "members" })}><Tlt id="projects.detail.addMember" /></button>
                                </div>
                                {!project.members.length && <p className="help"><Tlt id="projects.detail.noMembers" /></p>}
                                {project.members.map((member) => (
                                    <div key={member.id} className="kv" style={{ position: "relative" }}>
                                        <span style={{ display: "flex", gap: 10, alignItems: "center", color: "var(--ink)", fontFamily: "Inter, sans-serif", fontSize: 13 }}>
                                            <span className="av" style={{ width: 26, height: 26, fontSize: 11 }}>{initial(member.name)}</span>
                                            <span style={{ display: "flex", flexDirection: "column" }}><span>{member.name}</span><span className="meta">{skillText(member.skills)}</span></span>
                                        </span>
                                        <span style={{ display: "flex", gap: 10, alignItems: "center" }}>
                                            <span className="meta" style={{ whiteSpace: "nowrap" }}><Tlt id={`projects.role.${member.role}`} /></span>
                                            <AgentBadge status={member.status} />
                                            <button
                                                className="btn ghost"
                                                type="button"
                                                aria-haspopup="menu"
                                                aria-expanded={menu === member.id}
                                                aria-label={getText(<Tlt id="projects.detail.actionsFor" data={{ name: member.name }} />)}
                                                onClick={(event) => { event.stopPropagation(); setMenu(menu === member.id ? "" : member.id); }}
                                                style={{ width: 32, padding: 0 }}>
                                                <svg width="16" height="16" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><circle cx="5" cy="12" r="1.6" /><circle cx="12" cy="12" r="1.6" /><circle cx="19" cy="12" r="1.6" /></svg>
                                            </button>
                                        </span>
                                        {menu === member.id && (
                                            <div role="menu" style={{ position: "absolute", right: 0, top: 44, zIndex: 5, minWidth: 200, padding: 4, background: "var(--bg-200)", border: "1px solid var(--line-200)", borderRadius: 4, boxShadow: "var(--raise)", display: "flex", flexDirection: "column" }}>
                                                <a role="menuitem" href={`/team/${member.id}`} onClick={go(`/team/${member.id}`)} className="mitem"><Tlt id="projects.detail.viewAgent" /></a>
                                                <button role="menuitem" type="button" className="mitem" style={{ color: "var(--danger)" }} onClick={() => { setMenu(""); setDialog({ kind: "unassign", who: member }); }}><Tlt id="projects.detail.unassign" /></button>
                                            </div>
                                        )}
                                    </div>
                                ))}
                            </section>
                        </div>
                    )}

                    {tab === "knowledge" && (
                        <div style={{ display: "flex", flexDirection: "column", gap: 20 }}>
                            <section className="panel" aria-labelledby="k1">
                                <div className="ph">
                                    <h2 id="k1" className="lbl" style={{ margin: 0 }}><Tlt id="projects.knowledge.label" /></h2>
                                    <button className="btn secondary" type="button" aria-haspopup="dialog" onClick={() => setDialog({ kind: "knowledge" })}><Tlt id="projects.knowledge.addButton" /></button>
                                </div>
                                <p className="help" style={{ margin: 0 }}><Tlt id="projects.knowledge.help" data={{ project: project.name }} /></p>
                                {project.knowledge.length > 0 && (
                                    <div role="radiogroup" aria-label={getText(<Tlt id="projects.knowledge.filter" />)} style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
                                        {K_FILTERS.map((value) => (
                                            <button key={value} className={`chip ${value === kFilter ? "on" : ""}`} type="button" role="radio" aria-checked={value === kFilter} onClick={() => setKFilter(value)}>
                                                <Tlt id={`projects.knowledge.filters.${value}`} />
                                            </button>
                                        ))}
                                    </div>
                                )}
                                <div>
                                    {!project.knowledge.length && <p className="meta" style={{ margin: 0 }}><Tlt id="projects.knowledge.empty" /></p>}
                                    {project.knowledge.length > 0 && !knowledge.length && <p className="meta" style={{ margin: 0 }}><Tlt id="projects.knowledge.noneOfKind" /></p>}
                                    {knowledge.map((item) => (
                                        <div key={item.id} className="kv" style={{ gap: 14, flexWrap: "wrap" }}>
                                            <span style={rowLabel}>
                                                <span className="av" style={iconBox} aria-hidden="true">
                                                    <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5"><path d={isLink(item.detail) ? LINK_ICON : KNOWLEDGE_ICON[item.kind]} /></svg>
                                                </span>
                                                <span style={{ display: "flex", flexDirection: "column", minWidth: 0 }}>
                                                    <span style={{ fontWeight: 600 }}>{item.unreadable ? <Tlt id="projects.unreadable" /> : item.name}</span>
                                                    <span className="meta" style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                                                        {item.detail && (isLink(item.detail) ? <a href={item.detail.trim()} target="_blank" rel="noreferrer">{item.detail.trim()}</a> : item.detail)}
                                                        {item.detail && " · "}
                                                        {item.addedByYou ? <Tlt id="projects.knowledge.byYou" /> : <Tlt id="projects.knowledge.by" data={{ name: item.addedBy || "—" }} />} · <Ago timestamp={item.createdAt} />
                                                    </span>
                                                </span>
                                            </span>
                                            <span className="b idle"><span className="d" /><Tlt id={`projects.knowledge.kinds.${item.kind}`} /></span>
                                            <button className="btn ghost" type="button" onClick={() => setDialog({ kind: "knowledge", item })}><Tlt id="projects.edit" /></button>
                                            <button className="btn ghost" type="button" aria-label={getText(<Tlt id="projects.removeNamed" data={{ name: item.name }} />)} onClick={() => setDialog({ kind: "removeKnowledge", item })}><Tlt id="projects.remove" /></button>
                                        </div>
                                    ))}
                                </div>
                            </section>
                        </div>
                    )}

                    {tab === "settings" && (
                        <div style={{ display: "flex", flexDirection: "column", gap: 20 }}>
                            <section className="panel" aria-labelledby="s1">
                                <div className="ph">
                                    <h2 id="s1" className="lbl" style={{ margin: 0 }}><Tlt id="projects.settings.channels" /></h2>
                                    <button className="btn secondary" type="button" aria-haspopup="dialog" onClick={() => setDialog({ kind: "channel" })}><Tlt id="projects.channel.addButton" /></button>
                                </div>
                                {!project.channels.length && <p className="meta" style={{ margin: 0 }}><Tlt id="projects.channel.empty" /></p>}
                                {project.channels.map((channel) => {
                                    const name = getText(<Tlt id={`projects.channel.types.${channel.channelType}`} />);
                                    return (
                                        <div key={channel.id} className="kv" style={{ gap: 14, flexWrap: "wrap" }}>
                                            <span style={rowLabel}>
                                                <span className="av" style={iconBox} aria-hidden="true">
                                                    <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5"><path d={CHANNEL_ICON[channel.channelType]} /></svg>
                                                </span>
                                                <span style={{ display: "flex", flexDirection: "column", minWidth: 0 }}>
                                                    <span style={{ fontWeight: 600 }}>{name}</span>
                                                    <span className="meta" style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{channelMeta(channel)}</span>
                                                </span>
                                            </span>
                                            <span className={`b ${CHANNEL_STATUS_CLASS[channel.status]}`}><span className="d" /><Tlt id={`projects.channel.status.${channel.status}`} /></span>
                                            <button className="btn ghost" type="button" onClick={() => setDialog({ kind: "channel", channel })}><Tlt id="projects.edit" /></button>
                                            <button className="btn ghost" type="button" aria-label={getText(<Tlt id="projects.removeNamed" data={{ name }} />)} onClick={() => setDialog({ kind: "removeChannel", channel })}><Tlt id="projects.remove" /></button>
                                        </div>
                                    );
                                })}
                            </section>

                            <section className="panel" aria-labelledby="s2">
                                <div className="ph">
                                    <h2 id="s2" className="lbl" style={{ margin: 0 }}><Tlt id="projects.settings.budget" /></h2>
                                    {!bEditing ? (
                                        <button
                                            className="btn ghost"
                                            type="button"
                                            onClick={() => {
                                                setDBudget(project.budgetCents ? formatBudget(project.budgetCents) : "");
                                                setDAsk(project.askBeforeDeploy);
                                                setDTwo(project.twoReviewers);
                                                setBEditing(true);
                                            }}>
                                            <Tlt id="projects.edit" />
                                        </button>
                                    ) : (
                                        <div style={{ display: "flex", gap: 8 }}>
                                            <button className="btn ghost" type="button" onClick={() => setBEditing(false)}><Tlt id="projects.cancel" /></button>
                                            <button className="btn primary" type="button" onClick={saveBudget}><Tlt id="projects.save" /></button>
                                        </div>
                                    )}
                                </div>
                                <div className="kv">
                                    <label htmlFor="bud" style={settingLabel}><Tlt id="projects.settings.monthly" /></label>
                                    {!bEditing ? (
                                        <span className="mono" style={{ fontSize: 13, color: "var(--ink)" }}>{project.budgetCents ? formatBudget(project.budgetCents) : <Tlt id="projects.settings.notSet" />}</span>
                                    ) : (
                                        <input className="in" id="bud" value={dBudget} autoFocus placeholder="$0" onChange={(event) => setDBudget(event.target.value)} onKeyDown={(event) => event.key === "Enter" && saveBudget()} style={{ width: 110, textAlign: "right" }} />
                                    )}
                                </div>
                                <div className="kv">
                                    <span style={settingLabel}><Tlt id="projects.settings.spent" /></span>
                                    <span style={{ display: "flex", gap: 10, alignItems: "center" }}>
                                        <span className="mono" style={{ fontSize: 12, color: hot ? "var(--amber)" : "var(--ink)" }}>{formatCents(project.spendCents)}</span>
                                        <span className="bar" style={{ width: 80 }}><i className={hot ? "hot" : ""} style={{ width: `${spendPct}%` }} /></span>
                                    </span>
                                </div>
                                <div className="kv">
                                    <span id="t1" style={settingLabel}><Tlt id="projects.settings.askDeploy" /></span>
                                    {!bEditing ? (
                                        <span className="mono" style={{ fontSize: 13, color: "var(--ink)" }}><Tlt id={project.askBeforeDeploy ? "projects.on" : "projects.off"} /></span>
                                    ) : (
                                        <Toggle checked={dAsk} onChange={setDAsk} labelledBy="t1" />
                                    )}
                                </div>
                                <div className="kv">
                                    <span id="t2" style={settingLabel}><Tlt id="projects.settings.twoReviewers" /></span>
                                    {!bEditing ? (
                                        <span className="mono" style={{ fontSize: 13, color: "var(--ink)" }}><Tlt id={project.twoReviewers ? "projects.on" : "projects.off"} /></span>
                                    ) : (
                                        <Toggle checked={dTwo} onChange={setDTwo} labelledBy="t2" />
                                    )}
                                </div>
                            </section>

                            <section className="panel zone" aria-labelledby="s3">
                                <div className="ph"><h2 id="s3" className="lbl" style={{ margin: 0 }}><Tlt id="projects.settings.status" /></h2></div>
                                <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 16, flexWrap: "wrap" }}>
                                    <p className="help"><Tlt id={paused ? "projects.settings.statusPaused" : "projects.settings.statusActive"} /></p>
                                    {paused ? (
                                        <button className="btn secondary" type="button" onClick={() => setPaused(false)}><Tlt id="projects.settings.resume" /></button>
                                    ) : (
                                        <button className="btn danger" type="button" aria-haspopup="dialog" onClick={() => setDialog({ kind: "pause" })}><Tlt id="projects.settings.pause" /></button>
                                    )}
                                </div>
                            </section>
                        </div>
                    )}
                </div>
            </div>

            {dialog?.kind === "unassign" && <UnassignDialog project={project} who={dialog.who} agents={agents} onClose={closeDialog} onDone={(detail) => done(detail, true)} />}
            {dialog?.kind === "members" && <AddMemberDialog project={project} agents={agents} onClose={closeDialog} onDone={(detail) => done(detail, true)} />}
            {dialog?.kind === "knowledge" && <KnowledgeDialog project={project} item={dialog.item} onClose={closeDialog} onDone={(detail) => done(detail)} />}
            {dialog?.kind === "channel" && <ChannelDialog project={project} channel={dialog.channel} onClose={closeDialog} onDone={(detail) => done(detail)} />}
            {dialog?.kind === "removeKnowledge" && (
                <ConfirmDialog
                    label={<Tlt id="projects.knowledge.label" />}
                    title={<Tlt id="projects.knowledge.removeTitle" data={{ name: dialog.item.name }} />}
                    body={<Tlt id="projects.knowledge.removeBody" />}
                    confirm={<Tlt id="projects.remove" />}
                    onConfirm={() => removeKnowledge(dialog.item)}
                    onClose={closeDialog}
                />
            )}
            {dialog?.kind === "removeChannel" && (
                <ConfirmDialog
                    label={<Tlt id="projects.settings.channels" />}
                    title={<Tlt id="projects.channel.removeTitle" data={{ name: getText(<Tlt id={`projects.channel.types.${dialog.channel.channelType}`} />) }} />}
                    body={<Tlt id="projects.channel.removeBody" />}
                    confirm={<Tlt id="projects.remove" />}
                    onConfirm={() => removeChannel(dialog.channel)}
                    onClose={closeDialog}
                />
            )}
            {dialog?.kind === "pause" && (
                <ConfirmDialog
                    label={<Tlt id="projects.settings.status" />}
                    title={<Tlt id="projects.pause.title" data={{ name: project.name }} />}
                    body={<Tlt id="projects.pause.body" />}
                    confirm={<Tlt id="projects.settings.pause" />}
                    onConfirm={() => setPaused(true)}
                    onClose={closeDialog}
                />
            )}
        </div>
    );
}
