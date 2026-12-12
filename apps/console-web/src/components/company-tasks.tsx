import { getAPI } from "@clairejs/client";
import { getText, Tlt } from "@clairejs/react";
import { useNavigator } from "@clairejs/react-web";
import { useCallback, useEffect, useState } from "react";

import { AgentApi, contentContext, formatDate, NO_PROJECT, ProjectApi, RealtimeEventType, type RuntimeTask, TaskApi, TASKS_PER_PAGE } from "common";

import { type CompanyKeys, loadCompanyKeys } from "../helpers/agent-keys";
import { unlockedTenantId } from "../helpers/keys";
import { useRealtime } from "../helpers/realtime";
import { holder, open, readContent, type Row, STATUS_BADGE, type TeamRef } from "../helpers/task-view";

import { TaskBoard, TaskDialog } from "./project-tasks";
import { AgentChatLink } from "./agent-chat-link";
import { MemberAvatar } from "./projects-common";

import "./project-tasks.css";

//-- The company's tasks (Activities & Tasks → Tasks), a page at a time, newest first: all projects, one, or the work
//-- on no project; by feature (a project's) and by the day given; as a board or a list. A task opens in its dialog.

type View = "board" | "list";

const COLUMNS = ["name", "project", "giver", "assignee", "status", "created", "finished"] as const;
const DAY = 24 * 60 * 60 * 1000;

//-- a date input's value as the start of that day (from) or its end (to), in the browser's time zone
const dayStart = (value: string) => (value ? new Date(`${value}T00:00:00`).getTime() : undefined);
const dayEnd = (value: string) => (value ? new Date(`${value}T00:00:00`).getTime() + DAY - 1 : undefined);

export function CompanyTasks() {
    const navigator = useNavigator();
    const queries = navigator.getQueries();
    const [projectId, setProjectId] = useState(String(queries.project || ""));
    const [feature, setFeature] = useState<string>();
    const [from, setFrom] = useState("");
    const [to, setTo] = useState("");
    const [view, setView] = useState<View>(queries.view === "list" ? "list" : "board");
    const [page, setPage] = useState(1);
    const [projects, setProjects] = useState<{ id: string; name: string }[]>([]);
    //-- a picked project's features (its tags), to filter by
    const [tagsOf, setTagsOf] = useState<{ projectId: string; tags: string[] }>();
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

    useEffect(() => {
        if (!projectId || projectId === NO_PROJECT) return;
        void getAPI(ProjectApi).getProject(projectId).then((response) => response && setTagsOf({ projectId, tags: response.tags || [] }));
    }, [projectId]);
    const features = tagsOf?.projectId === projectId ? tagsOf.tags : [];

    const load = useCallback(async () => {
        if (!keys) return;
        const response = await getAPI(TaskApi).list({ ...(projectId && { projectId }), ...(feature && { tag: feature }), from: dayStart(from), to: dayEnd(to), ...(view === "board" && { hideCancelled: true }), page });
        if (!response) return;
        const rows = await Promise.all(response.tasks.map(async (task) => ({ task, summary: (await open(keys, task.content, contentContext.task(tenantId, task.ref, "content"), readContent))?.summary })));
        setList({ rows, total: response.total });
    }, [keys, projectId, feature, from, to, view, page, tenantId]);

    useEffect(() => {
        void load();
    }, [load]);
    useRealtime([RealtimeEventType.TASKS], () => void load());

    //-- any filter change starts again from the first page
    const filter = (change: () => void) => {
        change();
        setPage(1);
    };
    const pages = list ? Math.max(1, Math.ceil(list.total / TASKS_PER_PAGE)) : 1;
    const rows = list?.rows || [];
    const opened = rows.find((row) => row.task.id === openId);
    //-- the tasks above one, top first (as far as this page's tasks go)
    const trailOf = (task: RuntimeTask) => {
        const trail: Row[] = [];
        for (let parent = rows.find((row) => row.task.id === task.parentId); parent && !trail.includes(parent); parent = rows.find((row) => row.task.id === parent?.task.parentId)) trail.unshift(parent);
        return trail;
    };
    //-- an agent opens its chat; the tenant owner or a person outside the platform is only shown
    const person = (who: { name: string; avatarUrl?: string }, agentId?: string) => {
        const shown = (
            <>
                <MemberAvatar agent={who} style={{ width: 22, height: 22, fontSize: 10 }} />
                <span style={{ whiteSpace: "nowrap" }}>{who.name}</span>
            </>
        );
        return agentId && team.some((member) => member.id === agentId) ? (
            <AgentChatLink agent={{ id: agentId, ...who }} style={{ gap: 8 }}>{shown}</AgentChatLink>
        ) : (
            <span style={{ display: "inline-flex", alignItems: "center", gap: 8 }}>{shown}</span>
        );
    };
    //-- a person outside the platform (Slack, Lark, Telegram, Google Chat, email) by their account; otherwise an agent or the owner
    const giver = (task: RuntimeTask) => (task.giver ? { name: task.giver.email || task.giver.account } : holder(task.createdByAgentId, team));

    return (
        <div className="company-tasks">
            <div className="task-bar">
                <select className="in" aria-label={getText(<Tlt id="activities.tasks.project" />)} value={projectId} onChange={(event) => filter(() => { setProjectId(event.target.value); setFeature(undefined); })}>
                    <option value="">{getText(<Tlt id="activities.tasks.allProjects" />)}</option>
                    <option value={NO_PROJECT}>{getText(<Tlt id="activities.tasks.noProject" />)}</option>
                    {projects.map((item) => <option key={item.id} value={item.id}>{item.name}</option>)}
                </select>
                <label className="task-date">
                    <span className="lbl"><Tlt id="activities.tasks.from" /></span>
                    <input className="in" type="date" value={from} max={to || undefined} onChange={(event) => filter(() => setFrom(event.target.value))} />
                </label>
                <label className="task-date">
                    <span className="lbl"><Tlt id="activities.tasks.to" /></span>
                    <input className="in" type="date" value={to} min={from || undefined} onChange={(event) => filter(() => setTo(event.target.value))} />
                </label>
                <div className="task-view" role="group" aria-label={getText(<Tlt id="activities.tasks.view" />)}>
                    {(["board", "list"] as const).map((value) => (
                        <button key={value} type="button" className={view === value ? "on" : ""} aria-pressed={view === value} onClick={() => filter(() => setView(value))}>
                            <Tlt id={`activities.tasks.view.${value}`} />
                        </button>
                    ))}
                </div>
            </div>
            {features.length > 0 && (
                <div className="task-bar">
                    <div className="task-filter" role="group" aria-label={getText(<Tlt id="projects.tasks.features" />)}>
                        <span className="lbl"><Tlt id="projects.tasks.features" /></span>
                        <button type="button" className={`task-tag-chip ${!feature ? "on" : ""}`} aria-pressed={!feature} onClick={() => filter(() => setFeature(undefined))}>
                            <Tlt id="projects.tasks.allFeatures" />
                        </button>
                        {features.map((tag) => (
                            <button key={tag} type="button" className={`task-tag-chip ${feature === tag ? "on" : ""}`} aria-pressed={feature === tag} onClick={() => filter(() => setFeature(feature === tag ? undefined : tag))}>
                                {tag}
                            </button>
                        ))}
                    </div>
                </div>
            )}

            {!list ? (
                <span className="help"><Tlt id="projects.tasks.loading" /></span>
            ) : view === "board" ? (
                <>
                    {!rows.length && <p className="help" style={{ margin: "0 0 16px" }}><Tlt id="activities.tasks.none" /></p>}
                    <TaskBoard rows={rows} team={team} onOpen={setOpenId} />
                </>
            ) : (
                <div className="task-table-wrap">
                    <table className="task-table">
                        <thead>
                            <tr>
                                {COLUMNS.map((column) => <th key={column} scope="col"><Tlt id={`activities.tasks.col.${column}`} /></th>)}
                            </tr>
                        </thead>
                        <tbody>
                            {!rows.length && (
                                <tr>
                                    <td colSpan={COLUMNS.length} className="meta"><Tlt id="activities.tasks.none" /></td>
                                </tr>
                            )}
                            {rows.map(({ task, summary }) => (
                                <tr key={task.id}>
                                    <td className="task-table-name">
                                        <button type="button" className="task-table-title" title={summary} aria-haspopup="dialog" onClick={() => setOpenId(task.id)}>
                                            {summary || getText(<Tlt id="team.tasks.unreadable" />)}
                                        </button>
                                    </td>
                                    <td>{projects.find((item) => item.id === task.projectId)?.name || <span className="meta">—</span>}</td>
                                    <td>{person(giver(task), task.giver ? undefined : task.createdByAgentId)}</td>
                                    <td>{person(holder(task.ownerAgentId, team), task.ownerAgentId)}</td>
                                    <td>
                                        <span className={`b ${STATUS_BADGE[task.status]}`}>
                                            <span className="d" />
                                            <Tlt id={`team.tasks.status.${task.status}`} />
                                        </span>
                                    </td>
                                    <td className="meta task-table-date">{formatDate(task.createdAt)}</td>
                                    <td className="meta task-table-date">{task.doneAt ? formatDate(task.doneAt) : "—"}</td>
                                </tr>
                            ))}
                        </tbody>
                    </table>
                </div>
            )}

            {pages > 1 && (
                <nav className="task-pages" aria-label={getText(<Tlt id="activities.tasks.pages" />)}>
                    <button className="btn ghost sm" type="button" disabled={page <= 1} onClick={() => setPage(page - 1)}><Tlt id="activities.tasks.previous" /></button>
                    <span className="meta"><Tlt id="activities.tasks.pageOf" data={{ page: String(page), pages: String(pages) }} /></span>
                    <button className="btn ghost sm" type="button" disabled={page >= pages} onClick={() => setPage(page + 1)}><Tlt id="activities.tasks.next" /></button>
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
