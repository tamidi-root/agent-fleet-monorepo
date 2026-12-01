import { getAPI } from "@clairejs/client";
import { getText, Tlt } from "@clairejs/react";
import { useNavigator } from "@clairejs/react-web";
import { useCallback, useEffect, useState } from "react";

import { KNOWLEDGE_DETAIL_MAX, KNOWLEDGE_NAME_MAX, KnowledgeApi, KnowledgeKind, ProjectApi, type ProjectSummary, RealtimeEventType } from "common";

import { CompanySkills } from "../components/company-skills";
import { Ago, ProjectsDialog } from "../components/projects-common";
import { ConfirmDialog } from "../components/projects-dialogs";
import { Loading } from "../components/loading";
import { type KnowledgeView, type KnowledgeViews, readKnowledgeList } from "../helpers/knowledge-content";
import { notify } from "../helpers/notify";
import { sealKnowledge } from "../helpers/project-content";
import { useRealtime } from "../helpers/realtime";

import "./knowledge.css";

//-- Knowledge & Skills: what people and agents read (design/agent-runtime-plan.md §8), and the company's own skills
//-- (§5.4). Company knowledge is read by every agent; a project's by its members and the secretary. The owner writes any
//-- here; the secretary (anywhere) and a project's PM (its own) write from their work. Everything is sealed in this
//-- browser. ?tab= opens a tab directly.

const TABS = ["company", "projects", "skills"] as const;
type Tab = (typeof TABS)[number];
type KnowledgeTab = Exclude<Tab, "skills">;
const isTab = (value: unknown): value is Tab => TABS.some((tab) => tab === value);
const KINDS = [KnowledgeKind.GUIDELINE, KnowledgeKind.ASSET, KnowledgeKind.REFERENCE] as const;

const KIND_ICON: Record<KnowledgeKind, string> = {
    [KnowledgeKind.GUIDELINE]: "M6 3h9l3 3v15H6zM9 10h6M9 14h6M9 18h4",
    [KnowledgeKind.ASSET]: "M4 5h16v14H4zM4 15l5-5 4 4 3-3 4 4",
    [KnowledgeKind.REFERENCE]: "M5 4h14v16H5zM9 4v16",
};
const LINK_ICON = "M10 14a4 4 0 0 0 6 0l3-3a4 4 0 0 0-6-6l-1 1M14 10a4 4 0 0 0-6 0l-3 3a4 4 0 0 0 6 6l1-1";
const isLink = (value?: string) => !!value && /^https?:\/\//i.test(value.trim());

const iconBox = { background: "var(--bg-300)", borderColor: "var(--line-100)", color: "var(--ink-muted)" } as const;
const rowLabel = { display: "flex", gap: 12, alignItems: "center", flex: "1 1 260px", minWidth: 0, color: "var(--ink)", fontFamily: "Inter, sans-serif", fontSize: 13 } as const;
const footer = { display: "flex", justifyContent: "flex-end", gap: 8 } as const;

//-- add or change an item: company knowledge, or one project's
function KnowledgeDialog({ scope, item, projects, onClose, onSaved }: { scope: KnowledgeTab; item?: KnowledgeView; projects: ProjectSummary[]; onClose: () => void; onSaved: (views: KnowledgeViews) => void }) {
    const [projectId, setProjectId] = useState(item?.projectId ?? (scope === "projects" ? projects[0]?.id : undefined));
    const [kind, setKind] = useState<KnowledgeKind>(item?.kind || KnowledgeKind.GUIDELINE);
    const [name, setName] = useState(item?.name || "");
    const [detail, setDetail] = useState(item?.detail || "");
    const [saving, setSaving] = useState(false);
    const needsProject = scope === "projects" && !projectId;

    const save = async () => {
        if (!name.trim() || needsProject || saving) return;
        setSaving(true);
        try {
            const body = { ...(projectId && { projectId }), kind, content: await sealKnowledge(projectId, kind, { name, detail }) };
            const list = item ? await getAPI(KnowledgeApi).update(item.id, body) : await getAPI(KnowledgeApi).add(body);
            if (list) onSaved(await readKnowledgeList(list));
        } finally {
            setSaving(false);
        }
    };

    return (
        <ProjectsDialog labelledBy="kn-h" width={560} onClose={onClose}>
            <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
                <span className="lbl"><Tlt id={`knowledge.tab.${scope}`} /></span>
                <h2 id="kn-h" className="mono" style={{ margin: 0, fontSize: 20, lineHeight: "28px", fontWeight: 500 }}><Tlt id={item ? "knowledge.editTitle" : "knowledge.addTitle"} /></h2>
            </div>
            {scope === "projects" && (
                <div className="f">
                    <label className="lbl" htmlFor="kn-p"><Tlt id="knowledge.project" /></label>
                    <select className="fin" id="kn-p" value={projectId || ""} onChange={(event) => setProjectId(event.target.value || undefined)}>
                        {projects.map((project) => <option key={project.id} value={project.id}>{project.name}</option>)}
                    </select>
                </div>
            )}
            <div role="radiogroup" aria-label={getText(<Tlt id="knowledge.kind" />)} style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
                {KINDS.map((value) => (
                    <button key={value} className={`chip ${value === kind ? "on" : ""}`} type="button" role="radio" aria-checked={value === kind} onClick={() => setKind(value)}>
                        <Tlt id={`knowledge.kinds.${value}`} />
                    </button>
                ))}
            </div>
            <div className="f">
                <label className="lbl" htmlFor="kn-n"><Tlt id="knowledge.name" /></label>
                <input className="fin" id="kn-n" value={name} maxLength={KNOWLEDGE_NAME_MAX} autoFocus onChange={(event) => setName(event.target.value)} placeholder={getText(<Tlt id="knowledge.namePlaceholder" />)} />
            </div>
            <div className="f">
                <label className="lbl" htmlFor="kn-d"><Tlt id="knowledge.detail" /></label>
                <textarea className="fin" id="kn-d" value={detail} maxLength={KNOWLEDGE_DETAIL_MAX} onChange={(event) => setDetail(event.target.value)} placeholder={getText(<Tlt id="knowledge.detailPlaceholder" />)} style={{ height: 120, padding: "10px 12px", resize: "vertical", lineHeight: "22px" }} />
            </div>
            <div style={footer}>
                <button className="btn ghost" type="button" onClick={onClose}><Tlt id="knowledge.cancel" /></button>
                <button className="btn primary" type="button" onClick={save} disabled={!name.trim() || needsProject || saving}><Tlt id={item ? "knowledge.save" : "knowledge.add"} /></button>
            </div>
        </ProjectsDialog>
    );
}

function KnowledgeRow({ item, showProject, onEdit, onRemove }: { item: KnowledgeView; showProject: boolean; onEdit: () => void; onRemove: () => void }) {
    const edited = item.updatedAt > item.createdAt + 1000;
    return (
        <div className="kv" style={{ gap: 14, flexWrap: "wrap" }} data-testid="knowledge-item">
            <span style={rowLabel}>
                <span className="av" style={iconBox} aria-hidden="true">
                    <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5"><path d={isLink(item.detail) ? LINK_ICON : KIND_ICON[item.kind]} /></svg>
                </span>
                <span style={{ display: "flex", flexDirection: "column", minWidth: 0 }}>
                    <span style={{ fontWeight: 600 }}>{item.unreadable ? <Tlt id="knowledge.unreadable" /> : item.name}</span>
                    {item.detail && (
                        <span className="meta" style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                            {isLink(item.detail) ? <a href={item.detail.trim()} target="_blank" rel="noreferrer">{item.detail.trim()}</a> : item.detail}
                        </span>
                    )}
                    <span className="meta">
                        {showProject && item.projectName && <>{item.projectName} · </>}
                        <Tlt id="knowledge.addedBy" data={{ name: item.addedBy || "—" }} />
                        {" · "}
                        {edited ? <><Tlt id="knowledge.editedBy" data={{ name: item.updatedBy || item.addedBy || "—" }} /> <Ago timestamp={item.updatedAt} /></> : <Ago timestamp={item.createdAt} />}
                    </span>
                </span>
            </span>
            <span className="b idle"><span className="d" /><Tlt id={`knowledge.kinds.${item.kind}`} /></span>
            <button className="btn ghost" type="button" onClick={onEdit}><Tlt id="knowledge.edit" /></button>
            <button className="btn ghost" type="button" aria-label={getText(<Tlt id="knowledge.removeNamed" data={{ name: item.name }} />)} onClick={onRemove}><Tlt id="knowledge.remove" /></button>
        </div>
    );
}

const fetchKnowledge = async () => {
    const [list, all] = await Promise.all([getAPI(KnowledgeApi).list(), getAPI(ProjectApi).listProjects()]);
    return { ...(list && { views: await readKnowledgeList(list) }), ...(all && { projects: all.projects }) };
};

export default function KnowledgePage() {
    const navigator = useNavigator();
    const queryTab = navigator.getQueries().tab;
    const tab: Tab = isTab(queryTab) ? queryTab : "company";
    const setTab = (next: Tab) => navigator.navigate({ tab: next }, { mergeQueries: true, replace: true });
    const [views, setViews] = useState<KnowledgeViews>();
    const [projects, setProjects] = useState<ProjectSummary[]>([]);
    const [projectFilter, setProjectFilter] = useState<string>("all");
    const [dialog, setDialog] = useState<{ kind: "edit"; item?: KnowledgeView } | { kind: "remove"; item: KnowledgeView }>();

    const show = useCallback((next: { views?: KnowledgeViews; projects?: ProjectSummary[] }) => {
        if (next.views) setViews(next.views);
        if (next.projects) setProjects(next.projects);
    }, []);
    const load = useCallback(async () => show(await fetchKnowledge()), [show]);

    useEffect(() => {
        let live = true;
        void fetchKnowledge().then((next) => live && show(next));
        return () => {
            live = false;
        };
    }, [show]);
    //-- an agent writing knowledge, or the owner in another tab
    useRealtime([RealtimeEventType.KNOWLEDGE], () => void load());

    const remove = async (item: KnowledgeView) => {
        const list = await getAPI(KnowledgeApi).remove(item.id);
        if (list) {
            setViews(await readKnowledgeList(list));
            setDialog(undefined);
            notify({ message: getText(<Tlt id="knowledge.removed" data={{ name: item.name }} />), kind: "ok" });
        }
    };

    if (!views) return <div className="af-center"><Loading /></div>;

    const items = tab === "company" ? views.company : views.projects.filter((item) => projectFilter === "all" || item.projectId === projectFilter);
    const total = tab === "company" ? views.company.length : views.projects.length;
    const scope: KnowledgeTab = tab === "projects" ? "projects" : "company";

    return (
        <div className="pg-knowledge af-page">
            <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
                <h1 className="mono" style={{ margin: 0, fontSize: 26, lineHeight: "32px", fontWeight: 500, letterSpacing: "-0.01em" }}><Tlt id="knowledge.title" /></h1>
                <p className="help" style={{ margin: 0 }}><Tlt id="knowledge.subtitle" /></p>
            </div>

            <div>
                <div className="tabs" role="tablist" aria-label={getText(<Tlt id="knowledge.tabs" />)}>
                    {TABS.map((value) => (
                        <button key={value} type="button" role="tab" className={`tab ${value === tab ? "sel" : ""}`} aria-selected={value === tab} onClick={() => setTab(value)}>
                            <Tlt id={`knowledge.tab.${value}`} />
                            {value !== "skills" && <span className="cnt">{value === "company" ? views.company.length : views.projects.length}</span>}
                        </button>
                    ))}
                </div>
                <div role="tabpanel" style={{ paddingTop: 20 }}>
                    {tab === "skills" && <CompanySkills />}
                    {tab !== "skills" && (
                        <section className="panel" aria-labelledby="kn-list">
                            <div className="ph">
                                <h2 id="kn-list" className="lbl" style={{ margin: 0 }}><Tlt id={`knowledge.tab.${tab}`} /></h2>
                                <div style={{ display: "flex", gap: 8, alignItems: "center" }}>
                                    {tab === "projects" && projects.length > 0 && (
                                        <select className="fin" aria-label={getText(<Tlt id="knowledge.filterProject" />)} value={projectFilter} onChange={(event) => setProjectFilter(event.target.value)} style={{ height: 32, width: "auto" }}>
                                            <option value="all">{getText(<Tlt id="knowledge.allProjects" />)}</option>
                                            {projects.map((project) => <option key={project.id} value={project.id}>{project.name}</option>)}
                                        </select>
                                    )}
                                    <button className="btn secondary" type="button" aria-haspopup="dialog" disabled={tab === "projects" && !projects.length} onClick={() => setDialog({ kind: "edit" })}>
                                        <Tlt id="knowledge.addButton" />
                                    </button>
                                </div>
                            </div>
                            <p className="help" style={{ margin: 0 }}><Tlt id={`knowledge.help.${tab}`} /></p>
                            <div>
                                {tab === "projects" && !projects.length && <p className="meta" style={{ margin: 0 }}><Tlt id="knowledge.noProjects" /></p>}
                                {!total && (tab === "company" || projects.length > 0) && <p className="meta" style={{ margin: 0 }}><Tlt id={`knowledge.empty.${tab}`} /></p>}
                                {total > 0 && !items.length && <p className="meta" style={{ margin: 0 }}><Tlt id="knowledge.noneForProject" /></p>}
                                {items.map((item) => (
                                    <KnowledgeRow key={item.id} item={item} showProject={tab === "projects"} onEdit={() => setDialog({ kind: "edit", item })} onRemove={() => setDialog({ kind: "remove", item })} />
                                ))}
                            </div>
                        </section>
                    )}
                </div>
            </div>

            {dialog?.kind === "edit" && (
                <KnowledgeDialog
                    scope={scope}
                    item={dialog.item}
                    projects={projects}
                    onClose={() => setDialog(undefined)}
                    onSaved={(next) => {
                        setViews(next);
                        setDialog(undefined);
                    }}
                />
            )}
            {dialog?.kind === "remove" && (
                <ConfirmDialog
                    label={<Tlt id={`knowledge.tab.${tab}`} />}
                    title={<Tlt id="knowledge.removeTitle" data={{ name: dialog.item.name }} />}
                    body={<Tlt id={dialog.item.projectId ? "knowledge.removeBody.project" : "knowledge.removeBody.company"} />}
                    confirm={<Tlt id="knowledge.remove" />}
                    onConfirm={() => remove(dialog.item)}
                    onClose={() => setDialog(undefined)}
                />
            )}
        </div>
    );
}
