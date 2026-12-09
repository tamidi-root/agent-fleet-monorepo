import { getAPI } from "@clairejs/client";
import { getText, Tlt } from "@clairejs/react";
import { useNavigator } from "@clairejs/react-web";
import { useEffect, useState } from "react";
import { Fields } from "ui";

import { GOAL_MAX, isAgentInactive, ProjectApi, type ProjectAgent, Role } from "common";

import { useReloadCompany } from "../components/console-shell";
import { cancelClick, MemberAvatar, SkillCount } from "../components/projects-common";
import { sealGoal } from "../helpers/project-content";

import "./add-project.css";

const loadKey = (count: number) => (count === 0 ? "projects.new.load0" : count === 1 ? "projects.new.load1" : "projects.new.loadN");

export default function AddProjectPage() {
    const navigator = useNavigator();
    const reloadCompany = useReloadCompany();
    const [agents, setAgents] = useState<ProjectAgent[]>([]);
    const [name, setName] = useState("");
    const [goal, setGoal] = useState("");
    const [pmId, setPmId] = useState("");
    const [engineerIds, setEngineerIds] = useState<string[]>([]);
    const [saving, setSaving] = useState(false);

    useEffect(() => {
        (async () => {
            const team = await getAPI(ProjectApi).listAgents();
            //-- a deactivated agent joins no new project
            const all = (team?.agents || []).filter((agent) => !isAgentInactive(agent.status));
            setAgents(all);
            setPmId(all.find((agent) => agent.role === Role.PROJECT_MANAGER)?.id || "");
        })();
    }, []);

    const go = (path: string) => cancelClick(() => navigator.navigate(path));
    const pms = agents.filter((agent) => agent.role === Role.PROJECT_MANAGER);
    const engineers = agents.filter((agent) => agent.role === Role.ENGINEER);
    const pm = pms.find((agent) => agent.id === pmId);
    const chosen = engineers.filter((agent) => engineerIds.includes(agent.id));
    const canCreate = !!name.trim() && !saving;

    const toggleEngineer = (id: string) =>
        setEngineerIds((ids) => (ids.includes(id) ? ids.filter((value) => value !== id) : [...ids, id]));

    const create = async () => {
        if (!canCreate) return;
        setSaving(true);
        try {
            const created = await getAPI(ProjectApi).createProject({ name: name.trim(), pmId: pm?.id, engineerIds });
            //-- the goal is sealed for this project's id, so it is set once the project exists
            const project = created && goal.trim() ? await getAPI(ProjectApi).updateProject(created.id, { name: created.name, goal: await sealGoal(created.id, goal) }) : created;
            if (project) {
                await reloadCompany();
                navigator.navigate(`/projects/${project.id}`);
            }
        } finally {
            setSaving(false);
        }
    };

    return (
        <div className="pg-add-project af-page">
            <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
                <span className="lbl">
                    <a href="/projects" onClick={go("/projects")} style={{ color: "var(--ink-muted)", textDecoration: "none" }}><Tlt id="projects.list.title" /></a> / <Tlt id="projects.new.crumb" />
                </span>
                <h1 className="mono" style={{ margin: 0, fontSize: 26, lineHeight: "32px", fontWeight: 500, letterSpacing: "-0.01em" }}><Tlt id="projects.new.title" /></h1>
                <p className="help"><Tlt id="projects.new.help" /></p>
            </div>
            <div style={{ display: "flex", flexWrap: "wrap", gap: 24, alignItems: "flex-start" }}>
                <div style={{ flex: "999 1 560px", minWidth: 0, display: "flex", flexDirection: "column", gap: 24 }}>
                    <Fields busy={saving}>
                        <section className="panel" aria-labelledby="a1">
                            <div className="ph"><h2 id="a1" className="lbl" style={{ margin: 0 }}><Tlt id="projects.new.about" /></h2></div>
                            <div className="f">
                                <label className="lbl" htmlFor="pn"><Tlt id="projects.new.name" /></label>
                                <input className="fin" id="pn" value={name} onChange={(event) => setName(event.target.value)} placeholder="marketing-site" autoFocus style={{ fontFamily: '"JetBrains Mono", monospace' }} />
                            </div>
                            <div className="f">
                                <label className="lbl" htmlFor="pg"><Tlt id="projects.new.goal" /></label>
                                <textarea className="fin" id="pg" value={goal} maxLength={GOAL_MAX} onChange={(event) => setGoal(event.target.value)} style={{ height: 96, padding: "10px 12px", resize: "vertical", lineHeight: "22px" }} placeholder={getText(<Tlt id="projects.new.goalPlaceholder" />)} />
                            </div>
                        </section>

                        <section className="panel" aria-labelledby="a3">
                            <div className="ph">
                                <h2 id="a3" className="lbl" style={{ margin: 0 }}><Tlt id="projects.new.team" /></h2>
                                <a className="mono" href="/team/hire" onClick={go("/team/hire")} style={{ fontSize: 12 }}><Tlt id="projects.new.hire" /></a>
                            </div>
                            <div className="f">
                                <span className="lbl" id="pm-l"><Tlt id="projects.new.pm" /></span>
                                <div role="radiogroup" aria-labelledby="pm-l" style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
                                    {pms.map((agent) => (
                                        <button key={agent.id} type="button" role="radio" aria-checked={agent.id === pmId} className={`pick ${agent.id === pmId ? "on" : ""}`} onClick={() => setPmId(agent.id)}>
                                            <MemberAvatar agent={agent} />
                                            {agent.name}
                                            <span className="meta"><Tlt id={loadKey(agent.projects.length)} data={{ count: String(agent.projects.length) }} /></span>
                                        </button>
                                    ))}
                                    <a className="pick" href={`/team/hire?role=${Role.PROJECT_MANAGER}`} onClick={go(`/team/hire?role=${Role.PROJECT_MANAGER}`)} style={{ textDecoration: "none" }}>
                                        <span className="av">+</span>
                                        <Tlt id="projects.new.hirePm" />
                                    </a>
                                </div>
                            </div>
                            <div className="f">
                                <span className="lbl"><Tlt id="projects.new.engineers" /></span>
                                {engineers.length ? (
                                    <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
                                        {engineers.map((agent) => {
                                            const on = engineerIds.includes(agent.id);
                                            return (
                                                <button key={agent.id} type="button" aria-pressed={on} className={`pick ${on ? "on" : ""}`} onClick={() => toggleEngineer(agent.id)}>
                                                    <MemberAvatar agent={agent} />
                                                    {agent.name}
                                                    <span className="meta">
                                                        <SkillCount skills={agent.skills} />
                                                        {agent.projects.length > 0 && <> · <Tlt id="projects.new.onProject" data={{ id: agent.projects.map((project) => project.name).join(", ") }} /></>}
                                                    </span>
                                                </button>
                                            );
                                        })}
                                    </div>
                                ) : (
                                    <span className="help"><Tlt id="projects.new.noEngineers" /></span>
                                )}
                            </div>
                        </section>
                    </Fields>

                    <div style={{ display: "flex", justifyContent: "flex-end", gap: 12, flexWrap: "wrap" }}>
                        <a className="btn ghost" href="/projects" onClick={go("/projects")} style={{ height: 40, padding: "0 16px", fontSize: 13 }}><Tlt id="projects.cancel" /></a>
                        <button className="btn primary" type="button" onClick={create} disabled={!canCreate} aria-busy={saving} style={{ height: 40, padding: "0 16px", fontSize: 13 }}><Tlt id="projects.new.create" /></button>
                    </div>
                </div>

                <aside aria-label={getText(<Tlt id="projects.new.summary" />)} style={{ flex: "1 1 280px", minWidth: 0, background: "var(--bg-100)", border: "1px solid var(--line-100)", borderRadius: 4, padding: 24, display: "flex", flexDirection: "column", gap: 4 }}>
                    <span className="lbl"><Tlt id="projects.new.summaryLabel" /></span>
                    <div className="kv" style={{ marginTop: 8 }}><span><Tlt id="projects.new.sumName" /></span><span>{name.trim() || "—"}</span></div>
                    <div className="kv"><span><Tlt id="projects.new.sumPm" /></span><span>{pm ? pm.name : <Tlt id="projects.list.notAssigned" />}</span></div>
                    <div className="kv"><span><Tlt id="projects.new.sumEngineers" /></span><span>{chosen.length ? chosen.map((agent) => agent.name).join(", ") : <Tlt id="projects.list.noneYet" />}</span></div>
                    <p className="meta" style={{ margin: "14px 0 0", lineHeight: "20px" }}><Tlt id="projects.new.later" /></p>
                </aside>
            </div>
        </div>
    );
}
