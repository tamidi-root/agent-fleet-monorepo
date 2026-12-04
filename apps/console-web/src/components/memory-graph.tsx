import { getText, Tlt } from "@clairejs/react";
import Graph from "graphology";
import forceAtlas2 from "graphology-layout-forceatlas2";
import FA2Layout from "graphology-layout-forceatlas2/worker";
import { useEffect, useMemo, useRef, useState } from "react";
import Sigma from "sigma";
import type { NodeHoverDrawingFunction } from "sigma/rendering";

import { formatDate, isProvenanceRef, MEMORY_TYPE_GROUPS, memoryGroupOf, type MemoryNodeView, type MemoryState } from "common";

import { type OpenedMemory, openAgentMemory } from "../helpers/agent-memory";
import { unlockedKeys, unlockedTenantId } from "../helpers/keys";
import { ProjectsDialog } from "./projects-common";

//-- An agent's memory as a graph (Agent → Memory → View memory): the latest snapshot and the ops after it, opened in
//-- this browser, drawn with Sigma (WebGL, so thousands of entries stay smooth) and laid out by ForceAtlas2 in a worker.
//-- Colour = the ontology's group, size = how often the agent uses an entry; select one for what it holds, its
//-- relations and its sources. Loaded only when the dialog opens.

const GROUPS = Object.keys(MEMORY_TYPE_GROUPS);
const GROUP_COLOR_VARS = ["--chart-1", "--chart-2", "--chart-3", "--chart-4", "--chart-5", "--chart-6"];

const cssVar = (name: string, fallback: string) => getComputedStyle(document.documentElement).getPropertyValue(name).trim() || fallback;
//-- labels stay short on the canvas; the side panel has the whole title
const LABEL_MAX = 40;
const shortLabel = (text: string) => (text.length > LABEL_MAX ? `${text.slice(0, LABEL_MAX - 1)}…` : text);
const fold = (text: string) => text.normalize("NFD").replace(/[̀-ͯ]/g, "").replace(/đ/g, "d").toLowerCase();

interface Theme {
    groups: Record<string, string>;
    ink: string;
    faint: string;
    line: string;
    panel: string;
}

const themeColors = (): Theme => ({
    groups: Object.fromEntries(GROUPS.map((group, index) => [group, cssVar(GROUP_COLOR_VARS[index], "#8aa8ff")])),
    ink: cssVar("--ink", "#d7ffe0"),
    faint: cssVar("--ink-faint", "#5e8a6b"),
    line: cssVar("--line-200", "#457353"),
    panel: cssVar("--bg-300", "#16211a"),
});

//-- a highlighted entry's label on the theme's panel colour (Sigma's own is a white box, unreadable in the dark theme)
const drawHover =
    (theme: Theme): NodeHoverDrawingFunction =>
    (context, data, settings) => {
        const size = settings.labelSize;
        const pad = 4;
        context.font = `500 ${size}px ${settings.labelFont}`;
        const label = data.label || "";
        const x = data.x + data.size + 4;
        const height = size + pad * 2;
        context.beginPath();
        context.arc(data.x, data.y, data.size + 2, 0, Math.PI * 2);
        context.strokeStyle = theme.ink;
        context.lineWidth = 1.5;
        context.stroke();
        if (!label) return;
        context.beginPath();
        context.roundRect(x, data.y - height / 2, context.measureText(label).width + pad * 2, height, 3);
        context.fillStyle = theme.panel;
        context.fill();
        context.strokeStyle = theme.line;
        context.lineWidth = 1;
        context.stroke();
        context.fillStyle = theme.ink;
        context.fillText(label, x + pad, data.y + size / 3);
    };

const typeLabel = (type: string) => getText(<Tlt id={`team.memory.type.${type}`} />);
const relLabel = (rel: string) => getText(<Tlt id={`team.memory.rel.${rel}`} />);

//-- `project`: one project's entries (its id), the general ones (""), or all (undefined)
const visible = (node: MemoryNodeView, closed: boolean, hidden: Set<string>, project?: string) =>
    (closed || node.status === "active") && !hidden.has(memoryGroupOf(node.type)) && (project === undefined || node.projectId === project);

//-- the projects the entries belong to, named by their project entry (else their id)
const projectsOf = (state: MemoryState) => {
    const ids = [...new Set([...state.nodes.values()].map((node) => node.projectId).filter(Boolean))];
    const named = (id: string) => [...state.nodes.values()].find((node) => node.type === "project" && node.projectId === id)?.title || id;
    return ids.map((id) => ({ id, name: named(id) })).sort((a, b) => a.name.localeCompare(b.name));
};

function buildGraph(state: MemoryState, theme: Theme) {
    const graph = new Graph({ type: "directed", multi: true });
    const nodes = [...state.nodes.values()];
    nodes.forEach((node, index) => {
        //-- a circle to start from; the layout takes it from there
        const angle = (2 * Math.PI * index) / Math.max(1, nodes.length);
        graph.addNode(node.id, {
            x: Math.cos(angle) * 100,
            y: Math.sin(angle) * 100,
            label: shortLabel(node.title),
            size: Math.min(18, 4 + 2.2 * Math.log1p(node.uses)),
            color: node.status === "active" ? theme.groups[memoryGroupOf(node.type)] : theme.faint,
        });
    });
    for (const [key, edge] of state.edges) {
        if (graph.hasNode(edge.src) && graph.hasNode(edge.dst)) graph.addEdgeWithKey(key, edge.src, edge.dst, { rel: edge.rel, size: 1, color: theme.line, type: "arrow" });
    }
    //-- well-connected entries a little larger
    graph.forEachNode((node, attributes) => graph.setNodeAttribute(node, "size", Math.min(20, attributes.size + 0.6 * Math.sqrt(graph.degree(node)))));
    return graph;
}

function Source({ value }: { value: string }) {
    const mcp = /^mcp:([\w.-]+)\/([\w.-]+)(?: (\{.*\}))?$/s.exec(value);
    if (mcp) {
        return (
            <span className="mono" style={{ fontSize: 12, overflowWrap: "anywhere" }}>
                <Tlt id="team.memory.graph.viaConnector" data={{ connector: mcp[1], tool: mcp[2] }} /> {mcp[3] || ""}
            </span>
        );
    }
    if (/^https?:\/\//.test(value)) {
        return (
            <a href={value} target="_blank" rel="noreferrer noopener" className="mono" style={{ fontSize: 12, overflowWrap: "anywhere" }}>
                {value}
            </a>
        );
    }
    return <span className="mono" style={{ fontSize: 12, overflowWrap: "anywhere" }}>{value}</span>;
}

//-- "Learned in a task and 3 chat messages": only what applies
const learnedIn = (refs: string[]) => {
    const counted = (prefix: string, kind: string) => {
        const count = refs.filter((ref) => ref.startsWith(prefix)).length;
        return count ? getText(<Tlt id={`team.memory.graph.${kind}.${count === 1 ? "one" : "many"}`} data={{ count: String(count) }} />) : undefined;
    };
    const parts = [counted("task:", "tasks"), counted("chat:", "chats")].filter((part) => part !== undefined);
    return getText(<Tlt id="team.memory.graph.learnedIn" data={{ what: parts.join(getText(<Tlt id="team.memory.graph.and" />)) }} />);
};

function Details({ state, node, onPick }: { state: MemoryState; node: MemoryNodeView; onPick: (id: string) => void }) {
    const relations = [...state.edges.values()]
        .filter((edge) => edge.src === node.id || edge.dst === node.id)
        .map((edge) => ({ out: edge.src === node.id, rel: edge.rel, other: state.nodes.get(edge.src === node.id ? edge.dst : edge.src) }))
        .filter((item): item is { out: boolean; rel: string; other: MemoryNodeView } => !!item.other);
    const sources = node.refs.filter((ref) => !isProvenanceRef(ref));
    const learned = node.refs.filter(isProvenanceRef);
    const attrs = Object.entries(node.attrs).filter(([key]) => !key.startsWith("_"));

    return (
        <div style={{ display: "flex", flexDirection: "column", gap: 12 }}>
            <div>
                <span className="lbl">{typeLabel(node.type)}</span>
                {node.status !== "active" && <span className="b wait" style={{ marginLeft: 8 }}><span className="d" /><Tlt id={`team.memory.graph.status.${node.status}`} /></span>}
                <h3 style={{ margin: "4px 0 0", fontSize: 16, lineHeight: "22px", fontWeight: 500, overflowWrap: "anywhere" }}>{node.title}</h3>
            </div>
            {node.summary && <p style={{ margin: 0, fontSize: 13, lineHeight: "20px" }}>{node.summary}</p>}
            <span className="help">
                <Tlt id="team.memory.graph.meta" data={{ confidence: node.confidence.toFixed(2), uses: String(node.uses) }} />
                {node.updatedAt ? ` · ${formatDate(node.updatedAt)}` : ""}
            </span>
            {attrs.length > 0 && (
                <div>
                    {attrs.map(([key, value]) => (
                        <div key={key} className="kv">
                            <span>{key}</span>
                            <span style={{ overflowWrap: "anywhere", textAlign: "right" }}>{value}</span>
                        </div>
                    ))}
                </div>
            )}
            {relations.length > 0 && (
                <div style={{ display: "flex", flexDirection: "column", gap: 4 }}>
                    <span className="lbl"><Tlt id="team.memory.graph.relations" /></span>
                    {relations.map((item, index) => (
                        <button key={index} type="button" className="btn ghost sm" style={{ justifyContent: "flex-start", textAlign: "left", height: "auto", padding: "4px 8px" }} onClick={() => onPick(item.other.id)}>
                            <span style={{ color: "var(--ink-muted)" }}>{item.out ? relLabel(item.rel) : `← ${relLabel(item.rel)}`}</span>&nbsp;{item.other.title}
                        </button>
                    ))}
                </div>
            )}
            {sources.length > 0 && (
                <div style={{ display: "flex", flexDirection: "column", gap: 4 }}>
                    <span className="lbl"><Tlt id="team.memory.graph.sources" /></span>
                    {sources.map((ref) => <Source key={ref} value={ref} />)}
                </div>
            )}
            {learned.length > 0 && <span className="help">{learnedIn(learned)}</span>}
        </div>
    );
}

function GraphView({
    state,
    onPick,
    picked,
    closed,
    hidden,
    query,
    project,
}: {
    state: MemoryState;
    onPick: (id?: string) => void;
    picked?: string;
    closed: boolean;
    hidden: Set<string>;
    query: string;
    project?: string;
}) {
    const container = useRef<HTMLDivElement>(null);
    const renderer = useRef<Sigma>(undefined);
    const graph = useMemo(() => buildGraph(state, themeColors()), [state]);
    //-- what the reducers read; changes only refresh the drawing
    const view = useRef({ picked, hovered: undefined as string | undefined, closed, hidden, project, matches: new Set<string>() });
    //-- Sigma draws with WebGL: without it (an old or locked-down browser) the graph says so
    const [webgl] = useState(() => {
        const canvas = document.createElement("canvas");
        return !!(canvas.getContext("webgl2") || canvas.getContext("webgl"));
    });

    useEffect(() => {
        if (!container.current || !webgl) return;
        const theme = themeColors();
        const focusOf = () => view.current.hovered || view.current.picked;
        let sigma: Sigma;
        try {
            sigma = new Sigma(graph, container.current, {
                renderEdgeLabels: true,
                defaultEdgeType: "arrow",
                labelColor: { color: theme.ink },
                edgeLabelColor: { color: theme.faint },
                labelFont: "Inter, system-ui, sans-serif",
                labelSize: 12,
                edgeLabelSize: 11,
                //-- labels for every entry while there are few; the larger (more used, better connected) ones as memory grows
                labelRenderedSizeThreshold: graph.order > 40 ? 4.5 : 0,
                defaultDrawNodeHover: drawHover(theme),
                zIndex: true,
                nodeReducer: (node, data) => {
                    const entry = state.nodes.get(node);
                    if (!entry || !visible(entry, view.current.closed, view.current.hidden, view.current.project)) return { ...data, hidden: true };
                    const focus = focusOf();
                    if (view.current.matches.size && !view.current.matches.has(node)) return { ...data, color: theme.faint, label: "", zIndex: 0 };
                    if (focus && node !== focus && !graph.areNeighbors(node, focus)) return { ...data, color: theme.faint, label: "", zIndex: 0 };
                    return { ...data, zIndex: 1, highlighted: node === focus || view.current.matches.has(node), forceLabel: !!focus || view.current.matches.has(node) };
                },
                edgeReducer: (edge, data) => {
                    const [src, dst] = graph.extremities(edge);
                    const shown = (id: string) => {
                        const entry = state.nodes.get(id);
                        return !!entry && visible(entry, view.current.closed, view.current.hidden, view.current.project);
                    };
                    if (!shown(src) || !shown(dst)) return { ...data, hidden: true };
                    const focus = focusOf();
                    if (focus && src !== focus && dst !== focus) return { ...data, hidden: true };
                    return { ...data, ...(focus && { label: relLabel(String(graph.getEdgeAttribute(edge, "rel"))), color: theme.ink, size: 1.5 }) };
                },
            });
        } catch {
            return;
        }
        sigma.on("clickNode", ({ node }) => onPick(node));
        sigma.on("clickStage", () => onPick(undefined));
        sigma.on("enterNode", ({ node }) => {
            view.current.hovered = node;
            sigma.refresh({ skipIndexation: true });
        });
        sigma.on("leaveNode", () => {
            view.current.hovered = undefined;
            sigma.refresh({ skipIndexation: true });
        });
        renderer.current = sigma;

        //-- the layout runs in a worker for a few seconds (longer for larger memories), then stays put
        //-- strong gravity keeps entries with no relations yet near the rest rather than in a ring around them
        const layout = new FA2Layout(graph, { settings: { ...forceAtlas2.inferSettings(graph), strongGravityMode: true, gravity: 0.6, barnesHutOptimize: graph.order > 400 } });
        layout.start();
        const stop = setTimeout(() => layout.stop(), Math.min(8000, 1500 + graph.order * 4));
        return () => {
            clearTimeout(stop);
            layout.kill();
            sigma.kill();
            renderer.current = undefined;
        };
    }, [graph, state, onPick, webgl]);

    useEffect(() => {
        const folded = fold(query.trim());
        const matches = new Set(folded ? [...state.nodes.values()].filter((node) => fold(`${node.title} ${node.summary}`).includes(folded)).map((node) => node.id) : []);
        view.current = { ...view.current, picked, closed, hidden, project, matches };
        const sigma = renderer.current;
        if (!sigma) return;
        sigma.refresh({ skipIndexation: true });
        //-- the picked entry, or the only match, in the middle
        const focus = picked || (matches.size === 1 ? [...matches][0] : undefined);
        const position = focus && sigma.getNodeDisplayData(focus);
        if (position) void sigma.getCamera().animate({ x: position.x, y: position.y, ratio: 0.5 }, { duration: 400 });
    }, [picked, closed, hidden, project, query, state]);

    if (!webgl) return <span className="help"><Tlt id="team.memory.graph.noWebgl" /></span>;
    return (
        <div
            ref={container}
            role="img"
            aria-label={getText(<Tlt id="team.memory.graph.counts" data={{ nodes: String(state.nodes.size), edges: String(state.edges.size) }} />)}
            style={{ width: "100%", height: "100%", minHeight: 420, background: "var(--bg-100)", border: "1px solid var(--line-100)", borderRadius: 4 }}
        />
    );
}

export default function MemoryGraph({ agentId, name, onClose }: { agentId: string; name: string; onClose: () => void }) {
    const [opened, setOpened] = useState<OpenedMemory>();
    const [error, setError] = useState<string>();
    const [picked, setPicked] = useState<string>();
    const [closed, setClosed] = useState(false);
    const [hidden, setHidden] = useState<Set<string>>(new Set());
    const [query, setQuery] = useState("");
    //-- "*": every project's entries; "": the general ones; else one project's
    const [project, setProject] = useState("*");
    const colors = useMemo(() => themeColors().groups, []);

    useEffect(() => {
        let live = true;
        openAgentMemory(unlockedKeys(), unlockedTenantId(), agentId)
            .then((result) => live && setOpened(result))
            .catch((failure: unknown) => live && setError(failure instanceof Error ? failure.message : String(failure)));
        return () => {
            live = false;
        };
    }, [agentId]);

    const state = opened?.state;
    const active = state ? [...state.nodes.values()].filter((node) => node.status === "active").length : 0;
    const node = picked ? state?.nodes.get(picked) : undefined;
    const projects = useMemo(() => (state ? projectsOf(state) : []), [state]);
    const toggle = (group: string) =>
        setHidden((current) => {
            const next = new Set(current);
            if (!next.delete(group)) next.add(group);
            return next;
        });

    return (
        <ProjectsDialog labelledBy="memory-graph-h" width={1240} onClose={onClose}>
            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 12 }}>
                <h2 id="memory-graph-h" className="mono" style={{ margin: 0, fontSize: 20, lineHeight: "28px", fontWeight: 500 }}>
                    <Tlt id="team.memory.graph.title" data={{ name }} />
                </h2>
                <button className="btn ghost sm" type="button" onClick={onClose}><Tlt id="team.memory.graph.close" /></button>
            </div>

            {error && <span className="help" style={{ color: "var(--danger)" }}><Tlt id="team.memory.graph.failed" data={{ error }} /></span>}
            {!error && !state && <span className="help"><Tlt id="team.memory.graph.loading" data={{ name }} /></span>}
            {state && !state.nodes.size && !opened?.unreadable && <span className="help"><Tlt id="team.memory.graph.empty" data={{ name }} /></span>}
            {state && !state.nodes.size && !!opened?.unreadable && (
                <span className="help" style={{ color: "var(--danger)" }}><Tlt id="team.memory.graph.allUnreadable" data={{ name, count: String(opened.unreadable) }} /></span>
            )}

            {state && state.nodes.size > 0 && (
                <>
                    <div style={{ display: "flex", flexWrap: "wrap", alignItems: "center", gap: 12 }}>
                        <input
                            className="in"
                            type="search"
                            value={query}
                            onChange={(event) => setQuery(event.target.value)}
                            placeholder={getText(<Tlt id="team.memory.graph.search" />)}
                            aria-label={getText(<Tlt id="team.memory.graph.search" />)}
                            style={{ width: 240 }}
                        />
                        <div role="group" aria-label={getText(<Tlt id="team.memory.graph.groups" />)} style={{ display: "flex", flexWrap: "wrap", gap: 6 }}>
                            {GROUPS.map((group) => (
                                <button key={group} type="button" className="btn ghost sm" aria-pressed={!hidden.has(group)} onClick={() => toggle(group)} style={{ opacity: hidden.has(group) ? 0.45 : 1 }}>
                                    <span aria-hidden="true" style={{ width: 10, height: 10, borderRadius: 5, background: colors[group], display: "inline-block", marginRight: 6 }} />
                                    <Tlt id={`team.memory.group.${group}`} />
                                </button>
                            ))}
                        </div>
                        {projects.length > 0 && (
                            <select className="in" value={project} onChange={(event) => setProject(event.target.value)} aria-label={getText(<Tlt id="team.memory.graph.project" />)} style={{ width: 200 }}>
                                <option value="*">{getText(<Tlt id="team.memory.graph.allProjects" />)}</option>
                                <option value="">{getText(<Tlt id="team.memory.graph.general" />)}</option>
                                {projects.map((item) => <option key={item.id} value={item.id}>{item.name}</option>)}
                            </select>
                        )}
                        <label className="help" style={{ display: "flex", alignItems: "center", gap: 6, marginLeft: "auto" }}>
                            <input type="checkbox" checked={closed} onChange={(event) => setClosed(event.target.checked)} />
                            <Tlt id="team.memory.graph.closed" />
                        </label>
                    </div>
                    <span className="help">
                        <Tlt id="team.memory.graph.counts" data={{ nodes: String(active), edges: String(state.edges.size) }} />
                        {opened?.unreadable ? <> · <Tlt id="team.memory.graph.unreadable" data={{ count: String(opened.unreadable) }} /></> : null}
                        {opened?.truncated ? <> · <Tlt id="team.memory.graph.truncated" /></> : null}
                    </span>
                    <div style={{ display: "flex", gap: 16, height: "min(68vh, 760px)" }}>
                        <div style={{ flex: 1, minWidth: 0 }}>
                            <GraphView state={state} picked={picked} onPick={setPicked} closed={closed} hidden={hidden} query={query} project={project === "*" ? undefined : project} />
                        </div>
                        <aside aria-live="polite" style={{ flex: "0 0 300px", overflowY: "auto", paddingRight: 4 }}>
                            {node ? <Details state={state} node={node} onPick={setPicked} /> : <span className="help"><Tlt id="team.memory.graph.pick" /></span>}
                        </aside>
                    </div>
                </>
            )}
        </ProjectsDialog>
    );
}
