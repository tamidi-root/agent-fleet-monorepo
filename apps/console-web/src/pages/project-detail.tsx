import { getAPI } from "@clairejs/client";
import { getText, Tlt } from "@clairejs/react";
import { useNavigator } from "@clairejs/react-web";
import { useCallback, useEffect, useState } from "react";
import { Fields, Icon } from "ui";

import {
    ConnectorApi,
    type ConnectorInfo,
    ConnectorStatus,
    formatDate,
    GOAL_MAX,
    ProjectApi,
    type ProjectAgent,
    type ProjectDetail,
    ProjectStatus,
} from "common";

import { ConnectorIcon } from "../components/connector-icon";
import { ProjectSecrets } from "../components/project-secrets";
import { useIsOwner, useReloadCompany } from "../components/console-shell";
import { AgentChatLink } from "../components/agent-chat-link";
import { AgentBadge, cancelClick, MemberAvatar, ProjectBadge, SkillCount, Toggle } from "../components/projects-common";
import { AddMemberDialog, ConfirmDialog, ConnectorDialog, UnassignDialog } from "../components/projects-dialogs";
import { notify } from "../helpers/notify";
import { connectorMeta, type ConnectorView, type ProjectView, readProject, sealGoal } from "../helpers/project-content";

import "./project-detail.css";

//-- knowledge has its own page (Knowledge → Projects); its tasks are under Activities & Tasks → Tasks
//-- secrets: the tenant owner's only
const TABS = ["overview", "settings", "secrets"] as const;
type Tab = (typeof TABS)[number];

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
    const [tab, setTab] = useState<Tab>("overview");
    const [dialog, setDialog] = useState<Dialog>();
    const [menu, setMenu] = useState("");
    const [editing, setEditing] = useState(false);
    const [dName, setDName] = useState("");
    const [dGoal, setDGoal] = useState("");
    const [bEditing, setBEditing] = useState(false);
    const [dAsk, setDAsk] = useState(false);
    const [dProd, setDProd] = useState(false);
    const [connectors, setConnectors] = useState<ConnectorInfo[]>([]);
    //-- the save in flight: its button spins
    const [saving, setSaving] = useState<"project" | "settings" | "resume">();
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
        if (!name || saving) return;
        setSaving("project");
        try {
            const detail = await getAPI(ProjectApi).updateProject(project.id, { name, goal: await sealGoal(project.id, dGoal) });
            if (detail) {
                await show(detail);
                setEditing(false);
            }
        } finally {
            setSaving(undefined);
        }
    };

    const saveSettings = async () => {
        if (saving) return;
        setSaving("settings");
        try {
            const detail = await getAPI(ProjectApi).updateSettings(project.id, { askBeforeDeploy: dAsk, pmMayTestProduction: dProd });
            if (detail) {
                await show(detail);
                setBEditing(false);
            }
        } finally {
            setSaving(undefined);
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

    const resume = async () => {
        if (saving) return;
        setSaving("resume");
        try {
            await setPaused(false);
        } finally {
            setSaving(undefined);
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

    return (
        <div className="pg-project-detail af-page">
            <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
                <span className="lbl"><a href="/projects" onClick={go("/projects")} style={{ color: "var(--ink-muted)", textDecoration: "none" }}><Tlt id="projects.list.title" /></a> / {project.name}</span>
                <div style={{ display: "flex", gap: 12, alignItems: "center", flexWrap: "wrap" }}>
                    <h1 className="mono" style={{ margin: 0, fontSize: 26, lineHeight: "32px", fontWeight: 500, letterSpacing: "-0.01em" }}>{project.name}</h1>
                    <ProjectBadge status={project.status} />
                    <a className="btn secondary sm" href={`/activities?tab=tasks&project=${project.id}`} onClick={go(`/activities?tab=tasks&project=${project.id}`)} style={{ marginLeft: "auto" }}>
                        <Tlt id="projects.detail.tasks" />
                    </a>
                </div>
            </div>

            <div>
                <div className="tabs" role="tablist" aria-label={getText(<Tlt id="projects.detail.tabs" />)}>
                    {TABS.filter((value) => value !== "secrets" || owner).map((value) => (
                        <button key={value} type="button" role="tab" className={`tab ${value === tab ? "sel" : ""}`} aria-selected={value === tab} onClick={() => setTab(value)}>
                            <Tlt id={`projects.detail.tab.${value}`} />
                        </button>
                    ))}
                </div>
                <div role="tabpanel" style={{ paddingTop: 20 }}>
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
                                            <button className="btn primary" type="button" onClick={saveProject} disabled={!dName.trim() || !!saving} aria-busy={saving === "project"}><Tlt id="projects.save" /></button>
                                        </div>
                                    )}
                                </div>
                                <Fields busy={saving === "project"}>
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
                                </Fields>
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
                                            <AgentChatLink agent={member} style={{ gap: 10 }}>
                                                <MemberAvatar agent={member} style={{ width: 26, height: 26, fontSize: 11 }} />
                                                <span style={{ display: "flex", flexDirection: "column" }}><span>{member.name}</span><span className="meta"><SkillCount skills={member.skills} /></span></span>
                                            </AgentChatLink>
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

                    {tab === "secrets" && owner && <ProjectSecrets projectId={project.id} />}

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
                                        {owner && <button className="btn danger" type="button" aria-label={getText(<Tlt id="projects.removeNamed" data={{ name: item.name }} />)} onClick={() => setDialog({ kind: "removeConnector", item })}><Tlt id="projects.remove" /></button>}
                                    </div>
                                ))}
                            </section>

                            <section className="panel" aria-labelledby="s2">
                                <div className="ph">
                                    <h2 id="s2" className="lbl" style={{ margin: 0 }}><Tlt id="projects.settings.deploys" /></h2>
                                    {!bEditing ? (
                                        <button
                                            className="btn ghost"
                                            type="button"
                                            onClick={() => {
                                                setDAsk(project.askBeforeDeploy);
                                                setDProd(project.pmMayTestProduction);
                                                setBEditing(true);
                                            }}>
                                            <Tlt id="projects.edit" />
                                        </button>
                                    ) : (
                                        <div style={{ display: "flex", gap: 8 }}>
                                            <button className="btn ghost" type="button" onClick={() => setBEditing(false)}><Tlt id="projects.cancel" /></button>
                                            <button className="btn primary" type="button" onClick={saveSettings} disabled={!!saving} aria-busy={saving === "settings"}><Tlt id="projects.save" /></button>
                                        </div>
                                    )}
                                </div>
                                <Fields busy={saving === "settings"}>
                                    <div className="kv">
                                        <span id="t1" style={settingLabel}><Tlt id="projects.settings.askDeploy" /></span>
                                        {!bEditing ? (
                                            <span className="mono" style={{ fontSize: 13, color: "var(--ink)" }}><Tlt id={project.askBeforeDeploy ? "projects.on" : "projects.off"} /></span>
                                        ) : (
                                            <Toggle checked={dAsk} onChange={setDAsk} labelledBy="t1" />
                                        )}
                                    </div>
                                    {/* production is the tenant owner's call; where things run and how to test them is the project's knowledge */}
                                    <div className="kv">
                                        <span id="t2" style={settingLabel}><Tlt id="projects.settings.pmTestsProduction" /></span>
                                        {!bEditing || !owner ? (
                                            <span className="mono" style={{ fontSize: 13, color: "var(--ink)" }}><Tlt id={project.pmMayTestProduction ? "projects.on" : "projects.off"} /></span>
                                        ) : (
                                            <Toggle checked={dProd} onChange={setDProd} labelledBy="t2" />
                                        )}
                                    </div>
                                    <p className="help" style={{ margin: 0 }}><Tlt id="projects.settings.pmTestsProductionHelp" /></p>
                                </Fields>
                            </section>

                            <section className="panel zone" aria-labelledby="s3">
                                <div className="ph"><h2 id="s3" className="lbl" style={{ margin: 0 }}><Tlt id="projects.settings.status" /></h2></div>
                                <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 16, flexWrap: "wrap" }}>
                                    <p className="help"><Tlt id={paused ? "projects.settings.statusPaused" : "projects.settings.statusActive"} /></p>
                                    {paused ? (
                                        <button className="btn secondary" type="button" onClick={resume} disabled={!!saving} aria-busy={saving === "resume"}><Tlt id="projects.settings.resume" /></button>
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
