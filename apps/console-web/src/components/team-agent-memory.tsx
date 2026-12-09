import { getAPI } from "@clairejs/client";
import { getText, Tlt } from "@clairejs/react";
import { lazy, Suspense, useCallback, useRef, useState } from "react";
import { Fields, Icon } from "ui";

import { AgentApi, type AgentMemory, type AgentMemoryStorage, formatBytes, formatDate, MemoryMoveStatus, MemoryProvider, MemoryStatus, RealtimeEventType } from "common";

import { openAgentMemory } from "../helpers/agent-memory";
import { unlockedKeys, unlockedTenantId } from "../helpers/keys";
import { notify } from "../helpers/notify";
import { useRealtime } from "../helpers/realtime";
import { ProjectsDialog } from "./projects-common";
import { regionLabel } from "./settings-memory-aws";

//-- the graph libraries load only when the memory is opened
const MemoryGraph = lazy(() => import("./memory-graph"));


const STATUS_BADGE: Record<MemoryStatus, string> = {
    [MemoryStatus.NOT_SET]: "wait",
    [MemoryStatus.ACTIVE]: "okb",
    [MemoryStatus.NOT_CHECKED]: "action",
    [MemoryStatus.DISCONNECTED]: "offline",
};

export const storageName = (storage: AgentMemoryStorage) =>
    !storage.provider
        ? getText(<Tlt id="team.detail.memory.provider.none" />)
        : storage.provider === MemoryProvider.AWS && storage.bucket
          ? getText(<Tlt id="team.detail.memory.provider.awsBucket" data={{ bucket: storage.bucket }} />)
          : getText(<Tlt id={`team.detail.memory.provider.${storage.provider}`} />);

//-- what the Memory tab label says, if anything needs attention
export const memoryTabNote = (memory?: AgentMemory) => {
    if (!memory) return "";
    if (memory.move?.status === MemoryMoveStatus.COPYING) return getText(<Tlt id="team.detail.tabs.memoryMoving" />);
    if (memory.move?.status === MemoryMoveStatus.FAILED) return getText(<Tlt id="team.detail.tabs.memoryStopped" />);
    if (memory.status === MemoryStatus.DISCONNECTED) return getText(<Tlt id="team.detail.tabs.memoryDisconnected" />);
    if (memory.defaultStorage) return getText(<Tlt id="team.detail.tabs.memoryMovable" />);
    return "";
};

const box = { display: "flex", flexDirection: "column", gap: 10, padding: "14px 16px", background: "var(--bg-100)", border: "1px solid var(--line-100)", borderRadius: 4 } as const;

//-- Move: confirm, and choose whether the copy in platform storage is deleted (the platform can't delete in a company's
//-- own bucket)
function MoveDialog({ agentId, name, memory, onClose, onStarted }: { agentId: string; name: string; memory: AgentMemory; onClose: () => void; onStarted: (memory: AgentMemory) => void }) {
    const [deleteSource, setDeleteSource] = useState(true);
    const [starting, setStarting] = useState(false);
    const from = storageName(memory.storage);
    const to = storageName(memory.defaultStorage!);
    const fromPlatform = memory.storage.provider === MemoryProvider.PLATFORM;

    const start = async () => {
        if (starting) return;
        setStarting(true);
        try {
            const next = await getAPI(AgentApi).moveMemory(agentId, { deleteSource: fromPlatform && deleteSource });
            if (next) {
                notify({ message: getText(<Tlt id="team.detail.memory.move.started" data={{ name, to }} />), kind: "ok" });
                onStarted(next);
            }
        } finally {
            setStarting(false);
        }
    };

    return (
        <ProjectsDialog labelledBy="mm-h" width={520} onClose={onClose}>
            <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
                <span className="lbl"><Tlt id="team.detail.memory.move.label" /></span>
                <h2 id="mm-h" className="mono" style={{ margin: 0, fontSize: 20, lineHeight: "28px", fontWeight: 500 }}><Tlt id="team.detail.memory.move.title" data={{ name, to }} /></h2>
                <p className="help" style={{ margin: 0 }}><Tlt id="team.detail.memory.move.help" data={{ name, from, to }} /></p>
            </div>
            {fromPlatform ? (
                <Fields busy={starting}>
                <label style={{ display: "flex", gap: 10, alignItems: "flex-start", fontSize: 13, lineHeight: "20px", cursor: "pointer" }}>
                    <input type="checkbox" checked={deleteSource} onChange={(event) => setDeleteSource(event.target.checked)} style={{ marginTop: 3, accentColor: "var(--signal)" }} />
                    <span><Tlt id="team.detail.memory.move.deleteSource" /></span>
                </label>
                </Fields>
            ) : (
                <p className="help" style={{ margin: 0 }}><Tlt id="team.detail.memory.move.cantDelete" /></p>
            )}
            <div style={{ display: "flex", justifyContent: "flex-end", gap: 8, borderTop: "1px solid var(--line-100)", paddingTop: 14 }}>
                <button className="btn ghost" type="button" onClick={onClose}><Tlt id="team.cancel" /></button>
                <button className="btn primary" type="button" disabled={starting} aria-busy={starting} onClick={start}><Tlt id="team.detail.memory.move.confirm" /></button>
            </div>
        </ProjectsDialog>
    );
}

//-- where a move stands: copying, stopped, or just done
function MoveStatus({ agentId, name, memory, onChange }: { agentId: string; name: string; memory: AgentMemory; onChange: (memory: AgentMemory) => void }) {
    const move = memory.move!;
    const [busy, setBusy] = useState<"retry" | "cancel" | "dismiss" | null>(null);
    const from = storageName(move.from);
    const to = storageName(move.to);

    const act = async (action: "retry" | "cancel" | "dismiss") => {
        if (busy) return;
        setBusy(action);
        try {
            const api = getAPI(AgentApi);
            const next = action === "retry" ? await api.retryMemoryMove(agentId) : action === "cancel" ? await api.cancelMemoryMove(agentId) : await api.dismissMemoryMove(agentId);
            if (next) {
                action === "cancel" && notify({ message: getText(<Tlt id="team.detail.memory.move.cancelled" data={{ name, from }} />), kind: "ok" });
                onChange(next);
            }
        } finally {
            setBusy(null);
        }
    };

    const copied = <Tlt id="team.detail.memory.move.copied" data={{ objects: String(move.copiedObjects), size: formatBytes(move.copiedBytes) }} />;

    //-- shown until dismissed (kept on the server) or a newer move
    if (move.status === MemoryMoveStatus.DONE) {
        return (
            <div style={box} role="status">
                <div style={{ display: "flex", justifyContent: "space-between", alignItems: "flex-start", gap: 12 }}>
                    <span className="lbl" style={{ color: "var(--signal-text)" }}><Tlt id="team.detail.memory.move.done" data={{ to, date: formatDate(move.finishedAt) }} /></span>
                    <button
                        className="btn ghost sm"
                        type="button"
                        disabled={!!busy}
                        aria-busy={busy === "dismiss"}
                        aria-label={getText(<Tlt id="team.detail.memory.move.dismiss" />)}
                        onClick={() => act("dismiss")}
                        style={{ width: 24, height: 24, padding: 0, margin: "-4px -6px 0 0" }}>
                        <Icon name="close" size={14} />
                    </button>
                </div>
                <span className="help">
                    {copied}{" "}
                    {move.from.provider === MemoryProvider.PLATFORM ? (
                        <Tlt id={move.deleteSource ? "team.detail.memory.move.sourceDeleted" : "team.detail.memory.move.sourceKept"} />
                    ) : (
                        <Tlt id="team.detail.memory.move.deleteYourself" data={{ from }} />
                    )}
                </span>
                {move.error && <span className="help" style={{ color: "var(--danger)" }}>{move.error}</span>}
            </div>
        );
    }

    const failed = move.status === MemoryMoveStatus.FAILED;
    return (
        <div style={box} role="status">
            <span className="lbl" style={failed ? { color: "var(--danger)" } : undefined}>
                <Tlt id={failed ? "team.detail.memory.move.failed" : "team.detail.memory.move.copying"} data={{ to }} />
            </span>
            <span className="cap">{copied}</span>
            {failed && move.error && <span className="help" style={{ color: "var(--danger)", overflowWrap: "anywhere" }}>{move.error}</span>}
            <span className="help"><Tlt id={failed ? "team.detail.memory.move.failedHelp" : "team.detail.memory.move.paused"} data={{ name, from }} /></span>
            {failed && (
                <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
                    <button className="btn primary sm" type="button" disabled={!!busy} aria-busy={busy === "retry"} onClick={() => act("retry")}><Tlt id="team.detail.memory.move.retry" /></button>
                    <button className="btn ghost sm" type="button" disabled={!!busy} aria-busy={busy === "cancel"} onClick={() => act("cancel")}><Tlt id="team.detail.memory.move.cancel" /></button>
                </div>
            )}
        </div>
    );
}

//-- Agent → Memory tab: the agent's own memory setting (storage + embedding model, fixed when it was set up), what it
//-- holds, and moving it to the company's default storage.
export function AgentMemoryTab({ agentId, name, memory, onChange }: { agentId: string; name: string; memory: AgentMemory; onChange: (memory: AgentMemory) => void }) {
    const [moving, setMoving] = useState(false);
    const [viewing, setViewing] = useState(false);
    const loadMemory = useCallback(() => openAgentMemory(unlockedKeys(), unlockedTenantId(), agentId), [agentId]);
    const copying = memory.move?.status === MemoryMoveStatus.COPYING;
    const open = copying || memory.move?.status === MemoryMoveStatus.FAILED;
    const latest = useRef(onChange);
    latest.current = onChange;

    //-- the copy's progress and the agent's syncs arrive as live events
    useRealtime(
        [RealtimeEventType.MEMORY],
        async () => {
            const next = await getAPI(AgentApi).getMemory(agentId);
            next && latest.current(next);
        },
        agentId,
    );

    const embedding = memory.embedding;
    const storageRows = [
        { key: "storage", value: storageName(memory.storage) },
        { key: "region", value: memory.storage.location && regionLabel(memory.storage.location) },
    ].filter((row) => row.value);

    return (
        <div style={{ display: "flex", flexDirection: "column", gap: 20 }}>
            <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(min(320px, 100%), 1fr))", gap: 20, alignItems: "stretch" }}>
                <section className="card" aria-labelledby="m-storage">
                    <div className="ch">
                        <h2 id="m-storage" className="lbl" style={{ margin: 0 }}><Tlt id="team.detail.memory.storageTitle" /></h2>
                        <span className={`b ${STATUS_BADGE[memory.status]}`}><span className="d" /><Tlt id={`team.detail.memory.status.${memory.status}`} /></span>
                    </div>
                    <div>
                        {storageRows.map((row) => (
                            <div key={row.key} className="kv">
                                <span><Tlt id={`team.detail.memory.kv.${row.key}`} /></span>
                                <span style={{ overflowWrap: "anywhere", textAlign: "right" }}>{row.value}</span>
                            </div>
                        ))}
                    </div>
                    {memory.move && <MoveStatus agentId={agentId} name={name} memory={memory} onChange={onChange} />}
                    {memory.defaultStorage && !open && (
                        <>
                            <span className="help">
                                <Tlt id={memory.status === MemoryStatus.DISCONNECTED ? "team.detail.memory.disconnectedMove" : "team.detail.memory.otherStorage"} data={{ name, to: storageName(memory.defaultStorage) }} />
                            </span>
                            <div>
                                <button className="btn secondary sm" type="button" aria-haspopup="dialog" onClick={() => setMoving(true)}>
                                    <Tlt id="team.detail.memory.moveTo" data={{ to: storageName(memory.defaultStorage) }} />
                                </button>
                            </div>
                        </>
                    )}
                    {!memory.defaultStorage && memory.status === MemoryStatus.DISCONNECTED && <span className="help" style={{ color: "var(--danger)" }}><Tlt id="team.detail.memory.disconnected" data={{ name }} /></span>}
                </section>

                <section className="card" aria-labelledby="m-embed">
                    <div className="ch"><h2 id="m-embed" className="lbl" style={{ margin: 0 }}><Tlt id="team.detail.memory.embedTitle" /></h2></div>
                    <div>
                        <div className="kv"><span><Tlt id="team.detail.memory.kv.source" /></span><span>{embedding.provider ? getText(<Tlt id={`settings.ai.provider.${embedding.provider}`} />) : getText(<Tlt id="team.detail.memory.local" />)}</span></div>
                        <div className="kv"><span><Tlt id="team.detail.memory.kv.model" /></span><span className="mono" style={{ fontSize: 12 }}>{embedding.model}</span></div>
                        <div className="kv"><span><Tlt id="team.detail.memory.kv.dim" /></span><span className="mono" style={{ fontSize: 12 }}>{embedding.dim}</span></div>
                    </div>
                    <span className="help"><Tlt id="team.detail.memory.embedHelp" data={{ name }} /></span>
                </section>

                <section className="card" aria-labelledby="m-contents">
                    <div className="ch"><h2 id="m-contents" className="lbl" style={{ margin: 0 }}><Tlt id="team.detail.memory.contentsTitle" /></h2></div>
                    <div>
                        <div className="kv"><span><Tlt id="team.detail.memory.kv.entries" /></span><span className="mono" style={{ fontSize: 12 }}>{memory.nodes ?? 0}</span></div>
                        <div className="kv"><span><Tlt id="team.detail.memory.kv.size" /></span><span className="mono" style={{ fontSize: 12 }}>{formatBytes(memory.bytes)}</span></div>
                        <div className="kv">
                            <span><Tlt id="team.detail.memory.lastSync" /></span>
                            {memory.syncedAt ? <span className="mono" style={{ fontSize: 12 }}>{formatDate(memory.syncedAt)}</span> : <span className="b wait"><span className="d" /><Tlt id="team.detail.memory.notSynced" /></span>}
                        </div>
                    </div>
                    {memory.syncedAt && (
                        <div>
                            <button className="btn secondary sm" type="button" aria-haspopup="dialog" onClick={() => setViewing(true)}>
                                <Tlt id="team.detail.memory.view" />
                            </button>
                        </div>
                    )}
                </section>
            </div>

            {viewing && (
                <Suspense
                    fallback={
                        <ProjectsDialog labelledBy="memory-graph-h" width={1240} onClose={() => setViewing(false)}>
                            <h2 id="memory-graph-h" className="mono" style={{ margin: 0, fontSize: 20, lineHeight: "28px", fontWeight: 500 }}><Tlt id="team.memory.graph.title" data={{ name }} /></h2>
                            <span className="help"><Tlt id="team.memory.graph.loading" data={{ name }} /></span>
                        </ProjectsDialog>
                    }>
                    <MemoryGraph name={name} load={loadMemory} onClose={() => setViewing(false)} />
                </Suspense>
            )}

            {moving && (
                <MoveDialog
                    agentId={agentId}
                    name={name}
                    memory={memory}
                    onClose={() => setMoving(false)}
                    onStarted={(next) => {
                        setMoving(false);
                        onChange(next);
                    }}
                />
            )}
        </div>
    );
}
