import { getAPI } from "@clairejs/client";
import { getText, Tlt } from "@clairejs/react";
import { useNavigator } from "@clairejs/react-web";
import { useCallback, useEffect, useState } from "react";
import { Icon } from "ui";

import {
    ConnectorApi,
    type ConnectorInfo,
    ConnectorStatus,
    formatCents,
    formatDate,
    GOAL_MAX,
    percentOf,
    ProjectApi,
    type ProjectAgent,
    type ProjectDetail,
    ProjectStatus,
} from "common";

import { ConnectorIcon } from "../components/connector-icon";
import { useIsOwner, useReloadCompany } from "../components/console-shell";
import { ProjectTasks } from "../components/project-tasks";
import { AgentBadge, cancelClick, formatBudget, MemberAvatar, ProjectBadge, SkillCount, Toggle } from "../components/projects-common";
import { AddMemberDialog, ConfirmDialog, ConnectorDialog, UnassignDialog } from "../components/projects-dialogs";
import { notify } from "../helpers/notify";
import { connectorMeta, type ConnectorView, type ProjectView, readProject, sealGoal } from "../helpers/project-content";

import "./project-detail.css";

//-- knowledge has its own page (Knowledge → Projects); the tasks board comes first
const TABS = ["tasks", "overview", "settings"] as const;
type Tab = (typeof TABS)[number];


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
    | { kind: "connector"; item?: ConnectorView }
    | { kind: "removeConnector"; item: ConnectorView }
    | { kind: "pause" }
    | { kind: "delete" };

export default function ProjectDetailPage() {
    const navigator = useNavigator();
    const reloadCompany = useReloadCompany();
    const id = String(navigator.getParams().id || "");
    const [project, setProject] = useState<ProjectView | null>();
    const [agents, setAgents] = useState<ProjectAgent[]>([]);
    const [tab, setTab] = useState<Tab>("tasks");
    const [dialog, setDialog] = useState<Dialog>();
    const [menu, setMenu] = useState("");
    const [editing, setEditing] = useState(false);
    const [dName, setDName] = useState("");
    const [dGoal, setDGoal] = useState("");
    const [bEditing, setBEditing] = useState(false);
    const [dBudget, setDBudget] = useState("");
    const [dAsk, setDAsk] = useState(false);
    const [dTwo, setDTwo] = useState(false);
    const [connectors, setConnectors] = useState<ConnectorInfo[]>([]);
    //-- assigning connectors is the owner's call (the platform refuses anyone else)
    const owner = useIsOwner();

    const loadAgents = useCallback(async () => setAgents((await getAPI(ProjectApi).listAgents())?.agents || []), []);

    useEffect(() => {
        (async () => {
            const [detail, list] = await Promise.all([getAPI(ProjectApi).getProject(id).catch(() => undefined), getAPI(ConnectorApi).list().catch(() => undefined), loadAgents()]);
            setConnectors(list?.connectors || []);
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

    const removeConnector = async (item: ConnectorView) => {
        const detail = await getAPI(ProjectApi).removeConnector(project.id, item.id);
        if (detail) {
            await show(detail);
            setDialog(undefined);
            notify({ message: getText(<Tlt id="projects.connector.removed" data={{ name: item.name }} />), kind: "ok" });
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

    const deleteProject = async () => {
        if (await getAPI(ProjectApi).deleteProject(project.id)) {
            notify({ message: getText(<Tlt id="projects.delete.done" data={{ name: project.name }} />), kind: "ok" });
            reloadCompany();
            navigator.navigate("/projects");
        }
    };

    const paused = project.status === ProjectStatus.PAUSED;
    const spendPct = percentOf(project.spendCents, project.budgetCents);
    const hot = spendPct >= 80;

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
                    {tab === "tasks" && <ProjectTasks projectId={project.id} features={project.tags} />}
                    {tab === "overview" && (
                        <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(min(360px, 100%), 1fr))", gap: 20, alignItems: "start" }}>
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
                                            <MemberAvatar agent={member} style={{ width: 26, height: 26, fontSize: 11 }} />
                                            <span style={{ display: "flex", flexDirection: "column" }}><span>{member.name}</span><span className="meta"><SkillCount skills={member.skills} /></span></span>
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
                                                <Icon name="more" size={16} />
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

                    {tab === "settings" && (
                        <div style={{ display: "flex", flexDirection: "column", gap: 20 }}>
                            <section className="panel" aria-labelledby="s1">
                                <div className="ph">
                                    <h2 id="s1" className="lbl" style={{ margin: 0 }}><Tlt id="projects.settings.connectors" /></h2>
                                    {owner && <button className="btn secondary" type="button" aria-haspopup="dialog" onClick={() => setDialog({ kind: "connector" })}><Tlt id="projects.connector.addButton" /></button>}
                                </div>
                                {!project.connectors.length && <p className="meta" style={{ margin: 0 }}><Tlt id="projects.connector.empty" /></p>}
                                {project.connectors.map((item) => (
                                    <div key={item.id} className="kv" style={{ gap: 14, flexWrap: "wrap" }} data-testid="project-connector">
                                        <span style={rowLabel}>
                                            <span className="av" style={iconBox} aria-hidden="true">
                                                <ConnectorIcon kind={item.kind} size={16} />
                                            </span>
                                            <span style={{ display: "flex", flexDirection: "column", minWidth: 0 }}>
                                                <span style={{ fontWeight: 600 }}>{item.name} <span className="meta">· <Tlt id={`connectors.kind.${item.kind}`} /></span></span>
                                                <span className="meta" style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{item.unreadable ? <Tlt id="projects.connector.unreadable" /> : connectorMeta(item)}</span>
                                            </span>
                                        </span>
                                        <span className={`b ${item.status === ConnectorStatus.ACTIVE ? "okb" : "off"}`}><span className="d" /><Tlt id={`connectors.status.${item.status}`} /></span>
                                        {owner && <button className="btn ghost" type="button" onClick={() => setDialog({ kind: "connector", item })}><Tlt id="projects.edit" /></button>}
                                        {owner && <button className="btn ghost" type="button" aria-label={getText(<Tlt id="projects.removeNamed" data={{ name: item.name }} />)} onClick={() => setDialog({ kind: "removeConnector", item })}><Tlt id="projects.remove" /></button>}
                                    </div>
                                ))}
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
                                {owner && (
                                    <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 16, flexWrap: "wrap", paddingTop: 16, borderTop: "1px solid var(--line-100)" }}>
                                        <p className="help"><Tlt id={project.hasTasks ? "projects.settings.deleteHasTasks" : "projects.settings.deleteHelp"} /></p>
                                        <button className="btn danger" type="button" aria-haspopup="dialog" disabled={project.hasTasks} onClick={() => setDialog({ kind: "delete" })}><Tlt id="projects.settings.delete" /></button>
                                    </div>
                                )}
                            </section>
                        </div>
                    )}
                </div>
            </div>

            {dialog?.kind === "unassign" && <UnassignDialog project={project} who={dialog.who} agents={agents} onClose={closeDialog} onDone={(detail) => done(detail, true)} />}
            {dialog?.kind === "members" && <AddMemberDialog project={project} agents={agents} onClose={closeDialog} onDone={(detail) => done(detail, true)} />}
            {dialog?.kind === "connector" && <ConnectorDialog project={project} item={dialog.item} connectors={connectors} onClose={closeDialog} onDone={(detail) => done(detail)} />}
            {dialog?.kind === "removeConnector" && (
                <ConfirmDialog
                    label={<Tlt id="projects.settings.connectors" />}
                    title={<Tlt id="projects.connector.removeTitle" data={{ name: dialog.item.name }} />}
                    body={<Tlt id="projects.connector.removeBody" />}
                    confirm={<Tlt id="projects.remove" />}
                    onConfirm={() => removeConnector(dialog.item)}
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
            {dialog?.kind === "delete" && (
                <ConfirmDialog
                    label={<Tlt id="projects.settings.status" />}
                    title={<Tlt id="projects.delete.title" data={{ name: project.name }} />}
                    body={<Tlt id="projects.delete.body" />}
                    confirm={<Tlt id="projects.settings.delete" />}
                    typeToConfirm={project.name}
                    onConfirm={deleteProject}
                    onClose={closeDialog}
                />
            )}
        </div>
    );
}
