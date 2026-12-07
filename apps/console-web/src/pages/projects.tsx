import { getAPI } from "@clairejs/client";
import { Tlt } from "@clairejs/react";
import { useNavigator } from "@clairejs/react-web";
import { useEffect, useState } from "react";

import { formatCents, percentOf, ProjectApi, ProjectStatus } from "common";

import { Ago, cancelClick, formatBudget, MemberAvatar, ProjectBadge } from "../components/projects-common";
import { type ProjectSummaryView, readSummary } from "../helpers/project-content";

import "./projects.css";

const FILTERS = ["active", "paused", "all"] as const;
type Filter = (typeof FILTERS)[number];

//-- a project waiting on the owner still counts as active
const inFilter = (project: ProjectSummaryView, filter: Filter) =>
    filter === "all" || (filter === "paused" ? project.status === ProjectStatus.PAUSED : project.status !== ProjectStatus.PAUSED);

const COLUMNS = ["project", "status", "pm", "engineers", "budget", "last"] as const;

export default function ProjectsPage() {
    const navigator = useNavigator();
    const [projects, setProjects] = useState<ProjectSummaryView[]>();
    const [filter, setFilter] = useState<Filter>("active");

    useEffect(() => {
        (async () => {
            const response = await getAPI(ProjectApi).listProjects();
            //-- goals and repositories are envelopes: decrypted here, in the browser
            setProjects(await Promise.all((response?.projects || []).map(readSummary)));
        })();
    }, []);

    const go = (path: string) => cancelClick(() => navigator.navigate(path));
    const shown = (projects || []).filter((project) => inFilter(project, filter));

    return (
        <div className="pg-projects af-page">
            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "flex-end", gap: 16, flexWrap: "wrap" }}>
                <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
                    <span className="lbl"><Tlt id="projects.list.label" /></span>
                    <h1 className="mono" style={{ margin: 0, fontSize: 26, lineHeight: "32px", fontWeight: 500, letterSpacing: "-0.01em" }}><Tlt id="projects.list.title" /></h1>
                </div>
                <a className="btn primary" href="/projects/new" onClick={go("/projects/new")} style={{ height: 40, padding: "0 16px", fontSize: 13 }}><Tlt id="projects.list.new" /></a>
            </div>

            {projects && projects.length > 0 && (
                <div style={{ display: "flex", gap: 8, flexWrap: "wrap", alignItems: "center" }}>
                    {FILTERS.map((id) => (
                        <button key={id} className={`chip ${id === filter ? "on" : ""}`} type="button" aria-pressed={id === filter} onClick={() => setFilter(id)}>
                            <Tlt id={`projects.list.filter.${id}`} data={{ count: String(projects.filter((project) => inFilter(project, id)).length) }} />
                        </button>
                    ))}
                </div>
            )}

            {projects && !projects.length ? (
                <div className="empty">
                    <span className="mono" style={{ fontSize: 14, color: "var(--ink)" }}><Tlt id="projects.list.emptyTitle" /></span>
                    <p className="help"><Tlt id="projects.list.emptyHelp" /></p>
                    <a className="btn primary" href="/projects/new" onClick={go("/projects/new")}><Tlt id="projects.list.new" /></a>
                </div>
            ) : (
                <div style={{ border: "1px solid var(--line-100)", borderRadius: 4, background: "var(--bg-100)", overflowX: "auto" }}>
                    <table style={{ width: "100%", borderCollapse: "collapse", minWidth: 1080 }}>
                        <thead>
                            <tr>
                                {COLUMNS.map((column) => (
                                    <th key={column} scope="col"><Tlt id={`projects.list.col.${column}`} /></th>
                                ))}
                            </tr>
                        </thead>
                        <tbody>
                            {projects && !shown.length && (
                                <tr>
                                    <td colSpan={COLUMNS.length} className="meta"><Tlt id={`projects.list.none.${filter}`} /></td>
                                </tr>
                            )}
                            {shown.map((project) => {
                                const pct = percentOf(project.spendCents, project.budgetCents);
                                return (
                                    <tr key={project.id} className="prow">
                                        <td>
                                            <a href={`/projects/${project.id}`} onClick={go(`/projects/${project.id}`)} style={{ display: "flex", flexDirection: "column", gap: 2, textDecoration: "none", color: "var(--ink)" }}>
                                                <span className="mono" style={{ fontSize: 14, fontWeight: 500 }}>{project.name}</span>
                                                {project.goal && (
                                                    <span className="meta goal">
                                                        <span className="goal-text" title={project.goal}>{project.goal}</span>
                                                    </span>
                                                )}
                                                {project.repos?.map((repo) => (
                                                    <span key={repo} className="meta repo" title={repo}>{repo}</span>
                                                ))}
                                            </a>
                                        </td>
                                        <td><ProjectBadge status={project.status} /></td>
                                        <td>
                                            {project.pm ? (
                                                <div style={{ display: "flex", alignItems: "center", gap: 10 }}>
                                                    <MemberAvatar agent={project.pm} style={{ width: 26, height: 26, fontSize: 11 }} />
                                                    <span>{project.pm.name}</span>
                                                </div>
                                            ) : (
                                                <span className="meta"><Tlt id="projects.list.notAssigned" /></span>
                                            )}
                                        </td>
                                        <td>
                                            {project.engineers.length ? (
                                                <div style={{ display: "flex", alignItems: "center", gap: 10 }}>
                                                    <div className="stack">
                                                        {project.engineers.map((engineer) => <MemberAvatar key={engineer.id} agent={engineer} />)}
                                                    </div>
                                                    <span className="meta" style={{ whiteSpace: "nowrap" }}>{project.engineers.map((engineer) => engineer.name).join(", ")}</span>
                                                </div>
                                            ) : (
                                                <span className="meta"><Tlt id="projects.list.noneYet" /></span>
                                            )}
                                        </td>
                                        <td style={{ whiteSpace: "nowrap" }}>
                                            <div style={{ display: "flex", alignItems: "center", gap: 10 }}>
                                                <div className="bar" style={{ width: 80, flex: "none" }}><i className={pct >= 80 ? "hot" : ""} style={{ width: `${pct}%` }} /></div>
                                                <span className="mono" style={{ fontSize: 12, whiteSpace: "nowrap" }}>
                                                    {project.budgetCents ? (
                                                        `${formatCents(project.spendCents)} / ${formatBudget(project.budgetCents)}`
                                                    ) : (
                                                        <Tlt id="projects.list.noBudget" data={{ spend: formatCents(project.spendCents) }} />
                                                    )}
                                                </span>
                                            </div>
                                        </td>
                                        <td className="meta" style={{ whiteSpace: "nowrap" }}><Ago timestamp={project.lastActivityAt || project.createdAt} /></td>
                                    </tr>
                                );
                            })}
                        </tbody>
                    </table>
                </div>
            )}
        </div>
    );
}
