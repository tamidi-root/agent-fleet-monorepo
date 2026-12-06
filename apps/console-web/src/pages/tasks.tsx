import { getAPI } from "@clairejs/client";
import { getText, Tlt } from "@clairejs/react";
import { useNavigator } from "@clairejs/react-web";
import { useCallback, useEffect, useState } from "react";

import { AgentApi, contentContext, formatDate, ProjectApi, RealtimeEventType, type RuntimeTask, TaskApi, TASKS_PER_PAGE } from "common";

import { TaskDialog } from "../components/project-tasks";
import { cancelClick, MemberAvatar } from "../components/projects-common";
import { type CompanyKeys, loadCompanyKeys } from "../helpers/agent-keys";
import { unlockedTenantId } from "../helpers/keys";
import { useRealtime } from "../helpers/realtime";
import { holder, open, readContent, type Row, STATUS_BADGE, type TeamRef } from "../helpers/task-view";

import "./projects.css";
import "../components/project-tasks.css";

//-- All of the company's tasks, or one project's, a page at a time, newest first; a task opens in the board's dialog.
const COLUMNS = ["name", "project", "giver", "assignee", "status", "created", "finished", ""] as const;

export default function TasksPage() {
    const navigator = useNavigator();
    const [projectId, setProjectId] = useState(String(navigator.getQueries().project || ""));
    const [page, setPage] = useState(1);
    const [projects, setProjects] = useState<{ id: string; name: string }[]>([]);
    const [team, setTeam] = useState<TeamRef[]>([]);
    const [keys, setKeys] = useState<CompanyKeys>();
    const [list, setList] = useState<{ rows: Row[]; total: number }>();
    const [openId, setOpenId] = useState<string>();
    const tenantId = unlockedTenantId();

    useEffect(() => {
        void getAPI(ProjectApi).listProjects().then((response) => response && setProjects(response.projects));
        void getAPI(AgentApi).listAgents().then((response) => response && setTeam(response.agents));
        void loadCompanyKeys().then(setKeys);
    }, []);

    const load = useCallback(async () => {
        if (!keys) return;
        const response = await getAPI(TaskApi).list({ ...(projectId && { projectId }), page });
        if (!response) return;
        const rows = await Promise.all(response.tasks.map(async (task) => ({ task, summary: (await open(keys, task.content, contentContext.task(tenantId, task.ref, "content"), readContent))?.summary })));
        setList({ rows, total: response.total });
    }, [keys, projectId, page, tenantId]);

    useEffect(() => {
        void load();
    }, [load]);
    useRealtime([RealtimeEventType.TASKS], () => void load());

    const pickProject = (id: string) => {
        setProjectId(id);
        setPage(1);
    };
    const go = (path: string) => cancelClick(() => navigator.navigate(path));
    const pages = list ? Math.max(1, Math.ceil(list.total / TASKS_PER_PAGE)) : 1;
    const rows = list?.rows || [];
    const opened = rows.find((row) => row.task.id === openId);
    //-- the tasks above one, top first (as far as this page's tasks go)
    const trailOf = (task: RuntimeTask) => {
        const trail: Row[] = [];
        for (let parent = rows.find((row) => row.task.id === task.parentId); parent && !trail.includes(parent); parent = rows.find((row) => row.task.id === parent?.task.parentId)) trail.unshift(parent);
        return trail;
    };
    const person = (who: { name: string; avatarUrl?: string }) => (
        <span style={{ display: "inline-flex", alignItems: "center", gap: 8 }}>
            <MemberAvatar agent={who} style={{ width: 22, height: 22, fontSize: 10 }} />
            <span style={{ whiteSpace: "nowrap" }}>{who.name}</span>
        </span>
    );
    //-- a person outside the platform (Slack, Lark, Telegram, email) by their account; otherwise an agent or the owner
    const giver = (task: RuntimeTask) => (task.giver ? { name: task.giver.email || task.giver.account } : holder(task.createdByAgentId, team));

    return (
        <div className="pg-projects pg-tasks af-page">
            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "flex-end", gap: 16, flexWrap: "wrap" }}>
                <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
                    <span className="lbl"><a href="/projects" onClick={go("/projects")} style={{ color: "var(--ink-muted)", textDecoration: "none" }}><Tlt id="projects.list.title" /></a></span>
                    <h1 className="mono" style={{ margin: 0, fontSize: 26, lineHeight: "32px", fontWeight: 500, letterSpacing: "-0.01em" }}><Tlt id="projects.allTasks.title" /></h1>
                </div>
                <select className="in" aria-label={getText(<Tlt id="projects.allTasks.project" />)} value={projectId} onChange={(event) => pickProject(event.target.value)}>
                    <option value="">{getText(<Tlt id="projects.allTasks.allProjects" />)}</option>
                    {projects.map((project) => <option key={project.id} value={project.id}>{project.name}</option>)}
                </select>
            </div>

            {!list ? (
                <span className="help"><Tlt id="projects.tasks.loading" /></span>
            ) : (
                <div style={{ border: "1px solid var(--line-100)", borderRadius: 4, background: "var(--bg-100)", overflowX: "auto" }}>
                    <table style={{ width: "100%", borderCollapse: "collapse", minWidth: 1080 }}>
                        <thead>
                            <tr>
                                {COLUMNS.map((column) => <th key={column} scope="col">{column && <Tlt id={`projects.allTasks.col.${column}`} />}</th>)}
                            </tr>
                        </thead>
                        <tbody>
                            {!rows.length && (
                                <tr>
                                    <td colSpan={COLUMNS.length} className="meta"><Tlt id="projects.allTasks.none" /></td>
                                </tr>
                            )}
                            {rows.map(({ task, summary }) => (
                                <tr key={task.id} className="prow">
                                    <td style={{ maxWidth: 360 }}>
                                        <span title={summary} style={{ display: "block", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{summary || getText(<Tlt id="team.tasks.unreadable" />)}</span>
                                    </td>
                                    <td>{projects.find((project) => project.id === task.projectId)?.name || <span className="meta">—</span>}</td>
                                    <td>{person(giver(task))}</td>
                                    <td>{person(holder(task.ownerAgentId, team))}</td>
                                    <td>
                                        <span className={`b ${STATUS_BADGE[task.status]}`}>
                                            <span className="d" />
                                            <Tlt id={`team.tasks.status.${task.status}`} />
                                        </span>
                                    </td>
                                    <td className="meta" style={{ whiteSpace: "nowrap" }}>{formatDate(task.createdAt)}</td>
                                    <td className="meta" style={{ whiteSpace: "nowrap" }}>{task.doneAt ? formatDate(task.doneAt) : "—"}</td>
                                    <td style={{ textAlign: "right" }}>
                                        <button type="button" className="btn secondary sm" aria-haspopup="dialog" onClick={() => setOpenId(task.id)}><Tlt id="projects.allTasks.view" /></button>
                                    </td>
                                </tr>
                            ))}
                        </tbody>
                    </table>
                </div>
            )}

            {pages > 1 && (
                <nav style={{ display: "flex", justifyContent: "flex-end", alignItems: "center", gap: 8 }} aria-label={getText(<Tlt id="projects.allTasks.pages" />)}>
                    <button className="btn ghost sm" type="button" disabled={page <= 1} onClick={() => setPage(page - 1)}><Tlt id="projects.allTasks.previous" /></button>
                    <span className="meta"><Tlt id="projects.allTasks.pageOf" data={{ page: String(page), pages: String(pages) }} /></span>
                    <button className="btn ghost sm" type="button" disabled={page >= pages} onClick={() => setPage(page + 1)}><Tlt id="projects.allTasks.next" /></button>
                </nav>
            )}

            {opened && keys && (
                <TaskDialog
                    key={opened.task.id}
                    task={opened.task}
                    summary={opened.summary}
                    team={team}
                    keys={keys}
                    onChange={() => void load()}
                    trail={trailOf(opened.task)}
                    onOpenTask={setOpenId}
                    canOpen={(id) => rows.some((row) => row.task.id === id)}
                    onClose={() => setOpenId(undefined)}
                />
            )}
        </div>
    );
}
