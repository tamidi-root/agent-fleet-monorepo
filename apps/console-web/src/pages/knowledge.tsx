import { getAPI } from "@clairejs/client";
import { getText, Tlt } from "@clairejs/react";
import { useNavigator } from "@clairejs/react-web";
import { lazy, Suspense, useCallback, useEffect, useMemo, useState } from "react";
import { Fields, Icon, type IconName } from "ui";

import {
    AgentApi,
    KNOWLEDGE_DETAIL_MAX,
    KNOWLEDGE_FILE_ACCEPT,
    KNOWLEDGE_NAME_MAX,
    KNOWLEDGE_RETRYABLE,
    KnowledgeApi,
    KnowledgeKind,
    type KnowledgeLimits,
    type KnowledgeProcessing,
    KnowledgeState,
    ProjectApi,
    type ProjectSummary,
    RealtimeEventType,
    type TeamAgent,
} from "common";

import { CompanySkills } from "../components/company-skills";
import type { KnowledgeNames } from "../components/memory-graph";
import { Ago, ProjectsDialog } from "../components/projects-common";
import { ConfirmDialog } from "../components/projects-dialogs";
import { Loading } from "../components/loading";
import { AgentChatLink } from "../components/agent-chat-link";
import { AgentAvatar } from "../components/team-status";
import { type KnowledgeView, type KnowledgeViews, readKnowledgeList } from "../helpers/knowledge-content";
import { checkKnowledgeFile, type FileRefusal, uploadKnowledgeFile } from "../helpers/knowledge-file";
import { openMemoryLayer } from "../helpers/memory-layer";
import { notify } from "../helpers/notify";
import { sealKnowledge } from "../helpers/project-content";
import { useRealtime } from "../helpers/realtime";

import "./knowledge.css";

const MemoryGraph = lazy(() => import("../components/memory-graph"));

//-- Knowledge & Skills: what people and agents read (design/agent-runtime-plan.md §8), and the company's own skills
//-- (§5.4). Company knowledge is read by every agent; a project's by its members and the secretary. The owner writes any
//-- here; the secretary (anywhere) and a project's PM (its own) write from their work. Everything is sealed in this
//-- browser. ?tab= opens a tab directly.

const TABS = ["company", "projects", "skills"] as const;
type Tab = (typeof TABS)[number];
type KnowledgeTab = Exclude<Tab, "skills">;
const isTab = (value: unknown): value is Tab => TABS.some((tab) => tab === value);
//-- kinds have no behaviour (docs/shared-memory-plan.md, "Knowledge kinds"): items are saved, and re-sealed, as REFERENCE
const KIND = KnowledgeKind.REFERENCE;
const isLink = (value?: string) => !!value && /^https?:\/\//i.test(value.trim());
const megabytes = (bytes: number) => `${Math.round((bytes / (1024 * 1024)) * 10) / 10} MB`;

//-- a limit's value in words: megabytes, or a count of rows or columns
const limitText = (limits: KnowledgeLimits, key?: string) => {
    if (!key || !(key in limits)) return "";
    const value = limits[key as keyof KnowledgeLimits];
    return key.endsWith("_BYTES") ? megabytes(value) : String(value);
};

//-- the company's agents by id: who added, edited or read an item shows as its avatar (a person by name)
type Agents = Map<string, TeamAgent>;

function Who({ id, name, agents, title }: { id?: string; name?: string; agents: Agents; title?: string }) {
    const agent = id ? agents.get(id) : undefined;
    if (!agent) return <>{name || "—"}</>;
    return (
        <span className="kn-who">
            <AgentChatLink agent={agent} title={title || agent.name}>
                <AgentAvatar name={agent.name} role={agent.role} status={agent.status} size={18} src={agent.avatarUrl} />
            </AgentChatLink>
        </span>
    );
}

//-- where an item stands in shared memory: waiting, queued, processing, processed, or failed and why
function ProcessingState({ processing, limits }: { processing?: KnowledgeProcessing; limits: KnowledgeLimits }) {
    if (!processing) return null;
    const { state } = processing;
    if (state === KnowledgeState.PROCESSING) {
        return <span className="meta"><Tlt id="knowledge.state.PROCESSING" data={{ name: processing.claimedBy || "—" }} /></span>;
    }
    //-- read into memory: said once, by the badge, with who read it and when beside it
    if (state === KnowledgeState.PROCESSED) return null;
    if (state === KnowledgeState.FAILED && processing.failure) {
        const again = KNOWLEDGE_RETRYABLE.has(processing.failure) && !!processing.retryAt;
        return (
            <span className="meta" role="status">
                <Tlt id={`knowledge.failure.${processing.failure}`} data={{ limit: limitText(limits, processing.failureLimit) }} />
                {again && <> <Tlt id="knowledge.state.retry" /></>}
            </span>
        );
    }
    return <span className="meta"><Tlt id={`knowledge.state.${state}`} /></span>;
}

//-- a text item's preview: its Markdown as plain words (no #, **, `, list marks or link targets), on one run of text
const plainPreview = (markdown: string) =>
    markdown
        .replace(/```[\s\S]*?```/g, " ")
        .replace(/!?\[([^\]]*)\]\([^)]*\)/g, "$1")
        .replace(/^\s*\|?\s*:?-{3,}:?\s*(\|\s*:?-{3,}:?\s*)*\|?\s*$/gm, " ")
        .replace(/^\s{0,3}(#{1,6}|>|[-*+]|\d+[.)])\s+/gm, "")
        .replace(/`([^`]+)`/g, "$1")
        //-- emphasis only at a word's edges: snake_case and 2*3 stay as they are
        .replace(/(^|[\s(])(\*\*|__|\*|_|~~)(\S(?:.*?\S)?)\2(?=$|[\s).,;:!?])/gm, "$1$3")
        .replace(/^\s*([-*_]\s*){3,}$/gm, " ")
        .replace(/\|/g, " ")
        .replace(/\s+/g, " ")
        .trim();

//-- why a file can't be added, in words: which limit, and the file's own size or count
function Refusal({ refused }: { refused: FileRefusal }) {
    if (refused.reason === "size") return <Tlt id="knowledge.file.tooLarge" data={{ limit: megabytes(refused.limit), size: megabytes(refused.size) }} />;
    if (refused.reason === "rows" || refused.reason === "columns") return <Tlt id={`knowledge.file.${refused.reason}`} data={{ limit: String(refused.limit), count: String(refused.count) }} />;
    return <Tlt id={`knowledge.file.${refused.reason}`} />;
}

const iconBox = { background: "var(--bg-300)", borderColor: "var(--line-100)", color: "var(--ink-muted)" } as const;
const footer = { display: "flex", justifyContent: "flex-end", gap: 8 } as const;

//-- add or change an item: company knowledge, or one project's
function KnowledgeDialog({ scope, item, projects, limits, onClose, onSaved }: { scope: KnowledgeTab; item?: KnowledgeView; projects: ProjectSummary[]; limits: KnowledgeLimits; onClose: () => void; onSaved: (views: KnowledgeViews) => void }) {
    const [projectId, setProjectId] = useState(item?.projectId ?? (scope === "projects" ? projects[0]?.id : undefined));
    const [name, setName] = useState(item?.name || "");
    const [detail, setDetail] = useState(item?.detail || "");
    //-- direct text, or one file (an item keeps its own unless another is chosen)
    const [mode, setMode] = useState<"text" | "file">(item?.sealedFile ? "file" : "text");
    const [file, setFile] = useState<File>();
    const [refused, setRefused] = useState<FileRefusal>();
    const [saving, setSaving] = useState(false);
    const needsProject = scope === "projects" && !projectId;
    const hasFile = !!file || (!!item?.sealedFile && !!item.file);
    const ready = !!name.trim() && !needsProject && (mode === "text" || (hasFile && !refused));

    const choose = async (chosen?: File) => {
        setFile(undefined);
        setRefused(undefined);
        if (!chosen) return;
        const checked = await checkKnowledgeFile(chosen, limits);
        if ("refused" in checked) {
            setRefused(checked.refused);
            return;
        }
        setFile(chosen);
        if (!name.trim()) setName(chosen.name.replace(/\.[^.]+$/, "").slice(0, KNOWLEDGE_NAME_MAX));
    };

    const save = async () => {
        if (!ready || saving) return;
        setSaving(true);
        try {
            let body;
            if (mode === "file") {
                const checked = file && (await checkKnowledgeFile(file, limits));
                const uploaded = file && checked && "group" in checked ? await uploadKnowledgeFile(file, checked.group) : undefined;
                const sealed = uploaded?.sealed ?? item?.sealedFile;
                const info = uploaded?.info ?? item?.file;
                if (!sealed || !info) return;
                body = { ...(projectId && { projectId }), kind: KIND, file: info, content: await sealKnowledge(projectId, KIND, { name, file: sealed }) };
            } else {
                body = { ...(projectId && { projectId }), kind: KIND, content: await sealKnowledge(projectId, KIND, { name, detail }) };
            }
            const list = item ? await getAPI(KnowledgeApi).update(item.id, body) : await getAPI(KnowledgeApi).add(body);
            if (list) onSaved(await readKnowledgeList(list));
        } catch (error) {
            notify({ message: getText(<Tlt id="knowledge.file.uploadFailed" data={{ error: error instanceof Error ? error.message : String(error) }} />), kind: "error" });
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
            <Fields busy={saving}>
                {scope === "projects" && (
                    <div className="f">
                        <label className="lbl" htmlFor="kn-p"><Tlt id="knowledge.project" /></label>
                        <select className="fin" id="kn-p" value={projectId || ""} onChange={(event) => setProjectId(event.target.value || undefined)}>
                            {projects.map((project) => <option key={project.id} value={project.id}>{project.name}</option>)}
                        </select>
                    </div>
                )}
                <div className="f">
                    <label className="lbl" htmlFor="kn-n"><Tlt id="knowledge.name" /></label>
                    <input className="fin" id="kn-n" value={name} maxLength={KNOWLEDGE_NAME_MAX} autoFocus onChange={(event) => setName(event.target.value)} placeholder={getText(<Tlt id="knowledge.namePlaceholder" />)} />
                </div>
                <div className="f">
                    <div role="radiogroup" aria-label={getText(<Tlt id="knowledge.source" />)} style={{ display: "flex", gap: 8 }}>
                        {(["text", "file"] as const).map((value) => (
                            <button key={value} className={`chip ${value === mode ? "on" : ""}`} type="button" role="radio" aria-checked={value === mode} onClick={() => setMode(value)}>
                                <Tlt id={`knowledge.sources.${value}`} />
                            </button>
                        ))}
                    </div>
                    {mode === "text" ? (
                        <textarea
                            className="fin"
                            id="kn-d"
                            aria-label={getText(<Tlt id="knowledge.detail" />)}
                            value={detail}
                            maxLength={KNOWLEDGE_DETAIL_MAX}
                            onChange={(event) => setDetail(event.target.value)}
                            placeholder={getText(<Tlt id="knowledge.detailPlaceholder" />)}
                            style={{ height: 120, padding: "10px 12px", resize: "vertical", lineHeight: "22px" }}
                        />
                    ) : (
                        <>
                            <input className="kn-file" id="kn-f" type="file" accept={KNOWLEDGE_FILE_ACCEPT} onChange={(event) => void choose(event.target.files?.[0])} />
                            <label className={`kn-drop ${file ? "on" : ""}`} htmlFor="kn-f">
                                <Icon name="file" size={18} />
                                <span className="kn-drop-name">{file ? file.name : <Tlt id="knowledge.file.choose" />}</span>
                                {file && <span className="kn-drop-change"><Tlt id="knowledge.file.change" /></span>}
                            </label>
                            {!file && !refused && item?.sealedFile && <span className="meta"><Tlt id="knowledge.file.current" data={{ name: item.sealedFile.name }} /></span>}
                            {refused ? <span className="meta" role="alert" style={{ color: "var(--danger)" }}><Refusal refused={refused} /></span> : <span className="meta"><Tlt id="knowledge.file.help" /></span>}
                        </>
                    )}
                </div>
            </Fields>
            <div style={footer}>
                <button className="btn ghost" type="button" onClick={onClose}><Tlt id="knowledge.cancel" /></button>
                <button className="btn primary" type="button" onClick={save} disabled={!ready || saving} aria-busy={saving}><Tlt id={item ? "knowledge.save" : "knowledge.add"} /></button>
            </div>
        </ProjectsDialog>
    );
}

//-- an item's type: text, a link, or the file's
const typeOf = (item: KnowledgeView) => {
    if (item.sealedFile) return item.sealedFile.name.split(".").pop()?.toUpperCase() || "";
    return getText(<Tlt id={isLink(item.detail) ? "knowledge.type.link" : "knowledge.type.text"} />);
};
const iconOf = (item: KnowledgeView): IconName => (item.sealedFile ? "file" : isLink(item.detail) ? "link" : "reference");

//-- an item's state as a badge, in its meaning's colour: in memory, being read, waiting, to be tried again, failed
const badgeOf = (processing?: KnowledgeProcessing): [string, string] | undefined => {
    switch (processing?.state) {
        case KnowledgeState.PROCESSED:
            return ["okb", "READ"];
        case KnowledgeState.PROCESSING:
            return ["wait", "READING"];
        case KnowledgeState.FAILED:
            return processing.failure && KNOWLEDGE_RETRYABLE.has(processing.failure) && processing.retryAt ? ["act", "RETRYING"] : ["off", "FAILED"];
        case KnowledgeState.REMOVING:
            return ["idle", "REMOVING"];
        case KnowledgeState.PENDING:
        case KnowledgeState.WAITING:
            return ["idle", "WAITING"];
        default:
            return undefined;
    }
};

function KnowledgeRow({
    item,
    showProject,
    limits,
    agents,
    onGraph,
    onEdit,
    onRemove,
    onReprocess,
    reprocessing,
}: {
    item: KnowledgeView;
    showProject: boolean;
    limits: KnowledgeLimits;
    agents: Agents;
    onGraph: () => void;
    onEdit: () => void;
    onRemove: () => void;
    onReprocess: () => void;
    reprocessing: boolean;
}) {
    const edited = item.updatedAt > item.createdAt + 1000;
    const author = item.addedById || item.addedBy;
    const editor = item.updatedById || item.updatedBy || author;
    const added = <Who id={item.addedById} name={item.addedBy} agents={agents} title={getText(<Tlt id="knowledge.addedBy" data={{ name: item.addedBy || "—" }} />)} />;
    const changed = <Who id={item.updatedById || item.addedById} name={item.updatedBy || item.addedBy} agents={agents} title={getText(<Tlt id="knowledge.editedBy" data={{ name: item.updatedBy || item.addedBy || "—" }} />)} />;
    const state = item.processing?.state;
    const badge = badgeOf(item.processing);
    return (
        <div className="kn-row" data-testid="knowledge-item">
            <span className="av" style={{ ...iconBox, flex: "none" }} aria-hidden="true">
                <Icon name={iconOf(item)} size={16} />
            </span>
            <div className="kn-main">
                <span className="kn-name">{item.unreadable ? <Tlt id="knowledge.unreadable" /> : item.name}</span>
                {item.detail && (
                    <span className="kn-detail">
                        {isLink(item.detail) ? <a href={item.detail.trim()} target="_blank" rel="noreferrer">{item.detail.trim()}</a> : plainPreview(item.detail)}
                    </span>
                )}
            </div>
            <div className="kn-state">
                {badge && (
                    <span className="kn-badge-row">
                        <span className={`b ${badge[0]}`}><span className="d" /><Tlt id={`knowledge.badge.${badge[1]}`} /></span>
                        {state === KnowledgeState.PROCESSED && item.processing && (
                            <span className="kn-meta">
                                <Who id={item.processing.processedById} name={item.processing.processedBy} agents={agents} title={getText(<Tlt id="knowledge.readBy" data={{ name: item.processing.processedBy || "—" }} />)} />{" "}
                                {item.processing.processedAt ? <Ago timestamp={item.processing.processedAt} /> : null}
                            </span>
                        )}
                    </span>
                )}
                <span className="kn-meta kn-line">
                    {item.sealedFile ? item.sealedFile.name : typeOf(item)}
                    {showProject && item.projectName && <> · {item.projectName}</>}
                </span>
                <span className="kn-meta kn-line">
                    {/* each person and time once: the author, then who edited it when that is someone else */}
                    {!edited && <>{added} <Tlt id="knowledge.added" /> <Ago timestamp={item.createdAt} /></>}
                    {edited && editor === author && <>{added} <Tlt id="knowledge.edited" /> <Ago timestamp={item.updatedAt} /></>}
                    {edited && editor !== author && <>{added} <Tlt id="knowledge.added" /> · {changed} <Tlt id="knowledge.edited" /> <Ago timestamp={item.updatedAt} /></>}
                </span>
                <span className={`kn-why ${badge ? `tone-${badge[0]}` : ""}`}>
                    <ProcessingState processing={item.processing} limits={limits} />
                </span>
            </div>
            <div className="kn-actions">
                {/* what it became in shared memory: once an agent has read it */}
                {state === KnowledgeState.PROCESSED && (
                    <button className="btn ghost sm" type="button" aria-haspopup="dialog" aria-label={getText(<Tlt id="knowledge.graph.viewNamed" data={{ name: item.name }} />)} onClick={onGraph}>
                        <Tlt id="knowledge.graph.viewItem" />
                    </button>
                )}
                {/* again only after a failure (an edit is read again by itself) */}
                {state === KnowledgeState.FAILED && (
                    <button className="btn ghost sm" type="button" aria-label={getText(<Tlt id="knowledge.reprocessNamed" data={{ name: item.name }} />)} onClick={onReprocess} disabled={reprocessing} aria-busy={reprocessing}><Tlt id="knowledge.reprocess" /></button>
                )}
                <button className="btn ghost sm" type="button" onClick={onEdit}><Tlt id="knowledge.edit" /></button>
                <button className="btn ghost sm kn-remove" type="button" aria-label={getText(<Tlt id="knowledge.removeNamed" data={{ name: item.name }} />)} onClick={onRemove}><Tlt id="knowledge.remove" /></button>
            </div>
        </div>
    );
}

const fetchKnowledge = async () => {
    const [list, all, team] = await Promise.all([getAPI(KnowledgeApi).list(), getAPI(ProjectApi).listProjects(), getAPI(AgentApi).listAgents()]);
    return { ...(list && { views: await readKnowledgeList(list) }), ...(all && { projects: all.projects }), ...(team && { agents: team.agents }) };
};

export default function KnowledgePage() {
    const navigator = useNavigator();
    const queryTab = navigator.getQueries().tab;
    const tab: Tab = isTab(queryTab) ? queryTab : "company";
    const setTab = (next: Tab) => navigator.navigate({ tab: next }, { mergeQueries: true, replace: true });
    const [views, setViews] = useState<KnowledgeViews>();
    const [projects, setProjects] = useState<ProjectSummary[]>([]);
    const [agents, setAgents] = useState<Agents>(new Map());
    const [projectFilter, setProjectFilter] = useState<string>("all");
    //-- the item sent to be read again, while that request is in flight
    const [reprocessing, setReprocessing] = useState<string>();
    const [dialog, setDialog] = useState<{ kind: "edit"; item?: KnowledgeView } | { kind: "remove"; item: KnowledgeView } | { kind: "graph"; projectId?: string; name: string; item?: string }>();
    //-- the items by id, for the graph: an entry names the item it came from, and the search finds items by their text
    const names = useMemo<KnowledgeNames>(
        () => Object.fromEntries([...(views?.company || []), ...(views?.projects || [])].map((item) => [item.id, { name: item.name, text: item.detail || item.sealedFile?.name || "" }])),
        [views],
    );
    const graphProject = dialog?.kind === "graph" ? dialog.projectId : undefined;
    const loadGraph = useCallback(() => openMemoryLayer(graphProject), [graphProject]);

    const show = useCallback((next: { views?: KnowledgeViews; projects?: ProjectSummary[]; agents?: TeamAgent[] }) => {
        if (next.views) setViews(next.views);
        if (next.projects) setProjects(next.projects);
        if (next.agents) setAgents(new Map(next.agents.map((agent) => [agent.id, agent])));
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

    const reprocess = async (item: KnowledgeView) => {
        if (reprocessing) return;
        setReprocessing(item.id);
        try {
            const list = await getAPI(KnowledgeApi).reprocess(item.id);
            if (list) setViews(await readKnowledgeList(list));
        } finally {
            setReprocessing(undefined);
        }
    };

    if (!views) return <div className="af-center"><Loading /></div>;

    const items = tab === "company" ? views.company : views.projects.filter((item) => projectFilter === "all" || item.projectId === projectFilter);
    const total = tab === "company" ? views.company.length : views.projects.length;
    const scope: KnowledgeTab = tab === "projects" ? "projects" : "company";
    //-- the company's memory, or the one project shown
    const filtered = projects.find((project) => project.id === projectFilter);
    const graph = tab === "company" ? { name: getText(<Tlt id="knowledge.graph.company" />) } : filtered && { projectId: filtered.id, name: filtered.name };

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
                            <div className="ph wrap">
                                <h2 id="kn-list" className="lbl" style={{ margin: 0 }}><Tlt id={`knowledge.tab.${tab}`} /></h2>
                                <div style={{ display: "flex", gap: 12, alignItems: "center", flexWrap: "wrap" }}>
                                    {tab === "projects" && projects.length > 0 && (
                                        <select className="fin kn-filter" aria-label={getText(<Tlt id="knowledge.filterProject" />)} value={projectFilter} onChange={(event) => setProjectFilter(event.target.value)}>
                                            <option value="all">{getText(<Tlt id="knowledge.allProjects" />)}</option>
                                            {projects.map((project) => <option key={project.id} value={project.id}>{project.name}</option>)}
                                        </select>
                                    )}
                                    {graph && (
                                        <button className="btn secondary" type="button" aria-haspopup="dialog" onClick={() => setDialog({ kind: "graph", ...graph })}>
                                            <Tlt id="knowledge.graph.view" />
                                        </button>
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
                                    <KnowledgeRow
                                        key={item.id}
                                        item={item}
                                        showProject={tab === "projects"}
                                        limits={views.limits}
                                        agents={agents}
                                        onGraph={() => setDialog({ kind: "graph", projectId: item.projectId, name: item.name, item: item.id })}
                                        onEdit={() => setDialog({ kind: "edit", item })}
                                        onRemove={() => setDialog({ kind: "remove", item })}
                                        onReprocess={() => void reprocess(item)}
                                        reprocessing={reprocessing === item.id}
                                    />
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
                    limits={views.limits}
                    onClose={() => setDialog(undefined)}
                    onSaved={(next) => {
                        setViews(next);
                        setDialog(undefined);
                    }}
                />
            )}
            {dialog?.kind === "graph" && (
                <Suspense fallback={null}>
                    <MemoryGraph name={dialog.name} load={loadGraph} items={names} item={dialog.item} onClose={() => setDialog(undefined)} />
                </Suspense>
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
