//-- An agent's memory as the owner's browser rebuilds it (design/agent-runtime-plan.md §6–§7): the latest snapshot, then
//-- the op logs after it replayed in order, the same way the agent's runtime applies them (agent_runtime/memory.py).
//-- The objects are opened in the browser first; this only reads their plaintext.

export interface MemoryNodeView {
    id: string;
    type: string;
    title: string;
    summary: string;
    attrs: Record<string, string>;
    //-- where it came from: mcp:<connector>/<tool> {arguments}, a URL, knowledge/<doc>.md, task:<id>, chat:<message id>
    refs: string[];
    confidence: number;
    source: string;
    scope: string;
    //-- active | superseded | retired
    status: string;
    uses: number;
    updatedAt?: number;
    //-- the project the entry belongs to ("" for the agent's general entries and the company's)
    projectId: string;
}

export interface MemoryEdgeView {
    src: string;
    rel: string;
    dst: string;
    confidence: number;
}

export interface MemoryState {
    nodes: Map<string, MemoryNodeView>;
    edges: Map<string, MemoryEdgeView>;
}

export const MEMORY_RELATIONS = [
    "member_of", "owns", "works_on", "assigned_to", "reports_to",
    "part_of", "depends_on", "implements", "deployed_to", "documented_in",
    "decided_in", "supersedes", "contradicts", "affects", "blocks", "caused_by", "resolved_by",
    "prefers", "about", "mentions",
] as const;

//-- the ontology's groups (§7.1), for colouring and filtering
export const MEMORY_TYPE_GROUPS: Record<string, string[]> = {
    actors: ["person", "agent", "team", "organization"],
    work: ["project", "milestone", "epic", "task_outcome", "issue", "release", "incident", "estimate", "meeting", "routine", "follow_up", "commitment"],
    systems: ["account", "repository", "service", "component", "environment", "integration", "api"],
    claims: ["decision", "requirement", "constraint", "convention", "preference", "assumption", "risk", "open_question"],
    knowhow: ["procedure", "lesson", "term"],
    pointers: ["document", "review"],
};

export const memoryGroupOf = (type: string) => Object.keys(MEMORY_TYPE_GROUPS).find((group) => MEMORY_TYPE_GROUPS[group].includes(type)) || "pointers";

//-- refs that only say where a node was learned, not where its details can be read again
export const isProvenanceRef = (ref: string) => ref.startsWith("task:") || ref.startsWith("chat:");

type Json = Record<string, unknown>;

const isRecord = (value: unknown): value is Json => typeof value === "object" && value !== null && !Array.isArray(value);
const text = (value: unknown, fallback = "") => (typeof value === "string" ? value : fallback);
const num = (value: unknown, fallback: number) => (typeof value === "number" && Number.isFinite(value) ? value : fallback);
const strings = (value: unknown) => (Array.isArray(value) ? value.filter((item): item is string => typeof item === "string") : []);
const stringMap = (value: unknown): Record<string, string> =>
    isRecord(value) ? Object.fromEntries(Object.entries(value).filter((entry): entry is [string, string] => typeof entry[1] === "string")) : {};
const edgeKey = (src: string, rel: string, dst: string) => `${src}\u0000${rel}\u0000${dst}`;

const ALL_TYPES = new Set(Object.values(MEMORY_TYPE_GROUPS).flat());
const RELATIONS = new Set<string>(MEMORY_RELATIONS);

export const emptyMemoryState = (): MemoryState => ({ nodes: new Map(), edges: new Map() });

//-- a snapshot's nodes and edges (its vectors are the agent's business)
export const loadMemorySnapshot = (state: MemoryState, snapshot: unknown) => {
    if (!isRecord(snapshot)) return;
    for (const item of Array.isArray(snapshot.nodes) ? snapshot.nodes : []) {
        if (!isRecord(item) || typeof item.id !== "string" || !ALL_TYPES.has(text(item.type))) continue;
        state.nodes.set(item.id, {
            id: item.id,
            type: text(item.type),
            title: text(item.title, item.id),
            summary: text(item.summary),
            attrs: stringMap(item.attrs),
            refs: strings(item.refs),
            confidence: num(item.confidence, 0.7),
            source: text(item.source),
            scope: text(item.scope, "agent"),
            status: text(item.status, "active"),
            uses: num(item.uses, 0),
            updatedAt: typeof item.updatedAt === "number" ? item.updatedAt : undefined,
            projectId: text(item.projectId),
        });
    }
    for (const edge of Array.isArray(snapshot.edges) ? snapshot.edges : []) {
        if (isRecord(edge)) applyMemoryOp(state, { ...edge, op: "add_edge" });
    }
};

//-- one op, as the runtime's Memory._apply does it
export const applyMemoryOp = (state: MemoryState, op: unknown) => {
    if (!isRecord(op)) return;
    const at = num(op.at, 0) || undefined;
    switch (op.op) {
        case "upsert_node": {
            const id = text(op.id);
            if (!id || !ALL_TYPES.has(text(op.type))) return;
            const before = state.nodes.get(id);
            state.nodes.set(id, {
                id,
                type: text(op.type),
                title: text(op.title, before?.title ?? id.split(":").slice(1).join(":")),
                summary: text(op.summary, before?.summary ?? ""),
                attrs: isRecord(op.attrs) ? stringMap(op.attrs) : (before?.attrs ?? {}),
                refs: Array.isArray(op.refs) ? strings(op.refs) : (before?.refs ?? []),
                confidence: num(op.confidence, before?.confidence ?? 0.7),
                source: text(op.source, before?.source ?? ""),
                scope: text(op.scope, before?.scope ?? "agent"),
                status: text(op.status, before?.status ?? "active"),
                uses: before?.uses ?? 0,
                updatedAt: at ?? before?.updatedAt,
                projectId: typeof op.project_id === "string" ? op.project_id : (before?.projectId ?? ""),
            });
            return;
        }
        case "add_edge": {
            const src = text(op.src), rel = text(op.rel), dst = text(op.dst);
            if (src && dst && RELATIONS.has(rel)) state.edges.set(edgeKey(src, rel, dst), { src, rel, dst, confidence: num(op.confidence, 0.7) });
            return;
        }
        case "remove_edge":
            state.edges.delete(edgeKey(text(op.src), text(op.rel), text(op.dst)));
            return;
        case "add_ref": {
            const node = state.nodes.get(text(op.id));
            const ref = text(op.ref);
            if (node && ref && !node.refs.includes(ref)) state.nodes.set(node.id, { ...node, refs: [...node.refs, ref], updatedAt: at ?? node.updatedAt });
            return;
        }
        case "retire_node": {
            const node = state.nodes.get(text(op.id));
            if (!node) return;
            const into = text(op.into);
            state.nodes.set(node.id, { ...node, status: "retired", attrs: { ...node.attrs, _reason: text(op.reason), ...(into && { _into: into }) }, updatedAt: at ?? node.updatedAt });
            if (!into) return;
            //-- a merge: its relations move to the node it went into
            for (const [key, edge] of [...state.edges]) {
                if (edge.src !== node.id && edge.dst !== node.id) continue;
                state.edges.delete(key);
                const src = edge.src === node.id ? into : edge.src;
                const dst = edge.dst === node.id ? into : edge.dst;
                if (src !== dst && !state.edges.has(edgeKey(src, edge.rel, dst))) state.edges.set(edgeKey(src, edge.rel, dst), { ...edge, src, dst });
            }
            return;
        }
    }
};

//-- an op log file: one op per line
export const applyMemoryOpLog = (state: MemoryState, body: string) => {
    for (const line of body.split("\n")) {
        if (!line.trim()) continue;
        try {
            applyMemoryOp(state, JSON.parse(line));
        } catch {
            //-- a broken line is skipped (the runtime's restore skips it too)
        }
    }
};
