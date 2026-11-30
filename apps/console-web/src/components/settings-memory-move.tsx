import { getAPI } from "@clairejs/client";
import { getText, Tlt } from "@clairejs/react";
import { useEffect, useState } from "react";
import { Icon } from "ui";

import { CompanySettingsApi, formatBytes, formatDate, MemoryMoveStatus, MemoryProvider, percentOf, type SettingsMemory } from "common";

import { notify } from "../helpers/notify";
import { AwsSetup } from "./settings-memory-aws";

//-- a finished switch stays on the panel this long
const DONE_SHOWN_MS = 3 * 86_400_000;

const nameOf = (provider: MemoryProvider) => getText(<Tlt id={`settings.memory.provider.${provider}`} />);

const box = { display: "flex", flexDirection: "column", gap: 10, padding: "14px 16px", background: "var(--bg-100)", border: "1px solid var(--line-100)", borderRadius: 4 } as const;

//-- Where a switch stands: waiting for AWS, copying, failed, or just done
export function MoveStatus({ memory, onChange }: { memory: SettingsMemory; onChange: (memory: SettingsMemory) => void }) {
    const move = memory.move!;
    const [busy, setBusy] = useState(false);
    const from = nameOf(move.fromProvider);
    const to = nameOf(move.toProvider);

    const act = async (action: "retry" | "cancel") => {
        setBusy(true);
        try {
            const api = getAPI(CompanySettingsApi);
            const next = action === "retry" ? await api.retryMove() : await api.cancelMove();
            if (next) {
                action === "cancel" && notify({ message: getText(<Tlt id="settings.memory.move.cancelled" data={{ from }} />), kind: "ok" });
                onChange(next);
            }
        } finally {
            setBusy(false);
        }
    };

    if (move.status === MemoryMoveStatus.DONE) {
        if (!move.finishedAt || Date.now() - move.finishedAt > DONE_SHOWN_MS) return null;
        return (
            <div style={box} role="status">
                <span className="lbl" style={{ color: "var(--signal-text)" }}><Tlt id="settings.memory.move.done" data={{ to, date: formatDate(move.finishedAt) }} /></span>
                <span className="help">
                    <Tlt id="settings.memory.move.copied" data={{ objects: String(move.copiedObjects), size: formatBytes(move.copiedBytes) }} />{" "}
                    {move.fromProvider === MemoryProvider.PLATFORM ? (
                        <Tlt id={move.deleteSource ? "settings.memory.move.sourceDeleted" : "settings.memory.move.sourceKept"} />
                    ) : (
                        <Tlt id="settings.memory.move.deleteYourself" />
                    )}
                </span>
                {move.error && <span className="help" style={{ color: "var(--danger)" }}>{move.error}</span>}
            </div>
        );
    }

    if (move.status === MemoryMoveStatus.WAITING_FOR_AWS) {
        return (
            <div style={box} role="status">
                <span className="lbl"><Tlt id="settings.memory.move.waiting" /></span>
                <span className="help"><Tlt id="settings.memory.move.waitingHelp" data={{ from }} /></span>
                <div>
                    <button className="btn ghost sm" type="button" disabled={busy} onClick={() => act("cancel")}><Tlt id="settings.memory.move.cancel" /></button>
                </div>
            </div>
        );
    }

    const failed = move.status === MemoryMoveStatus.FAILED;
    return (
        <div style={box} role="status">
            <span className="lbl" style={failed ? { color: "var(--danger)" } : undefined}>
                <Tlt id={failed ? "settings.memory.move.failed" : "settings.memory.move.copying"} data={{ to }} />
            </span>
            <div className="bar"><i style={{ width: `${percentOf(move.agentsDone, move.agentsTotal || 1)}%` }} /></div>
            <span className="cap">
                <Tlt id="settings.memory.move.progress" data={{ done: String(move.agentsDone), total: String(move.agentsTotal) }} /> ·{" "}
                <Tlt id="settings.memory.move.copied" data={{ objects: String(move.copiedObjects), size: formatBytes(move.copiedBytes) }} />
            </span>
            {failed && move.error && <span className="help" style={{ color: "var(--danger)", overflowWrap: "anywhere" }}>{move.error}</span>}
            <span className="help"><Tlt id={failed ? "settings.memory.move.failedHelp" : "settings.memory.move.paused"} data={{ from }} /></span>
            {failed && (
                <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
                    <button className="btn primary sm" type="button" disabled={busy} onClick={() => act("retry")}><Tlt id="settings.memory.move.retry" /></button>
                    <button className="btn ghost sm" type="button" disabled={busy} onClick={() => act("cancel")}><Tlt id="settings.memory.move.cancel" /></button>
                </div>
            )}
        </div>
    );
}

//-- Switch storage: confirm, link AWS when it's the destination, and choose whether the platform copy is deleted
export function MoveDialog({ memory, onClose, onStarted }: { memory: SettingsMemory; onClose: () => void; onStarted: (memory: SettingsMemory) => void }) {
    const fromProvider = memory.provider === MemoryProvider.AWS ? MemoryProvider.AWS : MemoryProvider.PLATFORM;
    const toProvider = fromProvider === MemoryProvider.PLATFORM ? MemoryProvider.AWS : MemoryProvider.PLATFORM;
    const from = nameOf(fromProvider);
    const to = nameOf(toProvider);
    const [deleteSource, setDeleteSource] = useState(true);
    const [starting, setStarting] = useState(false);

    useEffect(() => {
        const onKey = (event: KeyboardEvent) => event.key === "Escape" && onClose();
        window.addEventListener("keydown", onKey);
        return () => window.removeEventListener("keydown", onKey);
    }, [onClose]);

    const toPlatform = async () => {
        setStarting(true);
        try {
            const next = await getAPI(CompanySettingsApi).startMove({ provider: MemoryProvider.PLATFORM });
            if (next) {
                notify({ message: getText(<Tlt id="settings.memory.move.startedPlatform" />), kind: "ok" });
                onStarted(next);
            }
        } finally {
            setStarting(false);
        }
    };

    return (
        <div className="overlay" onClick={(event) => event.target === event.currentTarget && onClose()}>
            <section role="dialog" aria-modal="true" aria-labelledby="mv-h" className="dialog" style={{ maxWidth: 640 }}>
                <div style={{ display: "flex", justifyContent: "space-between", alignItems: "flex-start", gap: 12 }}>
                    <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
                        <span className="lbl"><Tlt id="settings.memory.move.label" /></span>
                        <h2 id="mv-h" className="mono" style={{ margin: 0, fontSize: 20, lineHeight: "28px", fontWeight: 500 }}><Tlt id="settings.memory.move.title" data={{ to }} /></h2>
                        <p className="help"><Tlt id="settings.memory.move.help" data={{ from, to }} /></p>
                    </div>
                    <button className="btn ghost" type="button" aria-label={getText(<Tlt id="settings.memory.move.close" />)} onClick={onClose} style={{ width: 32, padding: 0 }}>
                        <Icon name="close" size={16} />
                    </button>
                </div>

                {fromProvider === MemoryProvider.PLATFORM ? (
                    <label style={{ display: "flex", gap: 10, alignItems: "flex-start", fontSize: 13, lineHeight: "20px", cursor: "pointer" }}>
                        <input type="checkbox" checked={deleteSource} onChange={(event) => setDeleteSource(event.target.checked)} style={{ marginTop: 3, accentColor: "var(--signal)" }} />
                        <span><Tlt id="settings.memory.move.deleteSource" /></span>
                    </label>
                ) : (
                    <p className="help"><Tlt id="settings.memory.move.cantDelete" /></p>
                )}

                {toProvider === MemoryProvider.AWS ? (
                    <AwsSetup memory={memory} onChange={onStarted} move={{ deleteSource }} onCancel={onClose} />
                ) : (
                    <div style={{ display: "flex", justifyContent: "flex-end", gap: 8 }}>
                        <button className="btn ghost" type="button" onClick={onClose}><Tlt id="settings.memory.cancel" /></button>
                        <button className="btn primary" type="button" disabled={starting} onClick={toPlatform}><Tlt id="settings.memory.move.start" /></button>
                    </div>
                )}
            </section>
        </div>
    );
}
