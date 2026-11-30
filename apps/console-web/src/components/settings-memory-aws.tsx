import { getAPI } from "@clairejs/client";
import { getText, Tlt } from "@clairejs/react";
import { type ReactNode, useEffect, useRef, useState } from "react";

import { CompanySettingsApi, MemoryMoveStatus, MemoryStatus, type MemoryTestResponse, type SettingsMemory } from "common";

import { notify } from "../helpers/notify";

export const CONNECT_POLL_MS = 5000;

export const regionLabel = (region: string) => (region === "ap-southeast-1" ? getText(<Tlt id="settings.memory.singapore" data={{ region }} />) : region);

const copy = async (text: string, message: string) => {
    await navigator.clipboard.writeText(text);
    notify({ message, kind: "ok" });
};

export function TestResults({ result }: { result: MemoryTestResponse }) {
    if (result.skipped) {
        return <p className="help" role="status"><Tlt id="settings.memory.testSkipped" /></p>;
    }

    return (
        <div role="status" style={{ display: "flex", flexDirection: "column", gap: 6, padding: "12px 14px", background: "var(--bg-100)", border: "1px solid var(--line-100)", borderRadius: 4 }}>
            <span className="lbl" style={{ color: result.ok ? "var(--signal-text)" : "var(--danger)" }}><Tlt id={result.ok ? "settings.memory.testPassed" : "settings.memory.testFailed"} /></span>
            {result.checks.map((check) => (
                <div key={check.id} style={{ display: "flex", gap: 10, fontSize: 13, lineHeight: "20px" }}>
                    <span className="mono" aria-hidden="true" style={{ color: check.ok ? "var(--signal-text)" : "var(--danger)" }}>{check.ok ? "✓" : "✗"}</span>
                    <span>
                        <Tlt id={`settings.memory.check.${check.id}`} />
                        {check.detail && <span className="meta" style={{ display: "block", whiteSpace: "normal" }}>{check.detail}</span>}
                    </span>
                </div>
            ))}
        </div>
    );
}

//-- The tenant's AWS storage, through the quick-create link: the AWS console opens with the stack filled in (region,
//-- bucket, KMS key can be changed there), AWS creates the role and bucket, and the stack reports back.
//-- `move`: switching the active storage to this one; the copy starts when the stack reports.
//-- `onCancel`: in a dialog, the footer gets Cancel next to Connect AWS.
export function AwsSetup({ memory, onChange, move, onCancel }: { memory: SettingsMemory; onChange: (memory: SettingsMemory) => void; move?: { deleteSource: boolean }; onCancel?: () => void }) {
    const [link, setLink] = useState<string>();
    const [busy, setBusy] = useState(false);
    const changed = useRef(onChange);
    changed.current = onChange;
    const moving = !!move;

    //-- while AWS creates the stack: the stack reports back and the storage turns active (or the switch starts)
    useEffect(() => {
        if (!link) return;
        const timer = setInterval(async () => {
            const next = await getAPI(CompanySettingsApi).getMemory();
            const reported = moving ? !!next?.move && next.move.status !== MemoryMoveStatus.WAITING_FOR_AWS : next?.status === MemoryStatus.ACTIVE;
            if (next && reported) {
                notify({ message: getText(<Tlt id={moving ? "settings.memory.move.started" : "settings.memory.connected"} data={{ bucket: next.move?.toBucket || next.bucket || "" }} />), kind: "ok" });
                setLink(undefined);
                changed.current(next);
            }
        }, CONNECT_POLL_MS);
        return () => clearInterval(timer);
    }, [link, moving]);

    const connect = async () => {
        setBusy(true);
        try {
            const response = await getAPI(CompanySettingsApi).connectAws(move ? { move: true, deleteSource: move.deleteSource } : {});
            if (response) {
                setLink(response.url);
                window.open(response.url, "_blank", "noopener");
            }
        } finally {
            setBusy(false);
        }
    };

    const footer = (buttons: ReactNode) => (
        <div style={{ display: "flex", justifyContent: "flex-end", gap: 8, flexWrap: "wrap" }}>
            {onCancel && <button className="btn ghost" type="button" onClick={onCancel}><Tlt id="settings.memory.cancel" /></button>}
            {buttons}
        </div>
    );

    if (!memory.connectAvailable) {
        return (
            <>
                <p className="help"><Tlt id="settings.memory.connectUnavailable" /></p>
                {onCancel && footer(null)}
            </>
        );
    }

    if (link) {
        return (
            <div style={{ display: "flex", flexDirection: "column", gap: 12, padding: "14px 16px", background: "var(--bg-100)", border: "1px solid var(--line-100)", borderRadius: 4 }}>
                <span className="lbl" role="status"><Tlt id="settings.memory.waiting.title" /></span>
                <p className="help"><Tlt id="settings.memory.waiting.help" /></p>
                <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
                    <a className="btn secondary sm" href={link} target="_blank" rel="noopener noreferrer"><Tlt id="settings.memory.waiting.open" /></a>
                    <button className="btn secondary sm" type="button" onClick={() => copy(link, getText(<Tlt id="settings.memory.waiting.copied" />))}><Tlt id="settings.memory.waiting.copy" /></button>
                    <button className="btn ghost sm" type="button" onClick={() => setLink(undefined)}><Tlt id="settings.memory.cancel" /></button>
                </div>
            </div>
        );
    }

    return (
        <>
            <p className="help"><Tlt id="settings.memory.connectNote" /></p>
            {footer(
                <button className={`btn primary${onCancel ? "" : " sm"}`} type="button" disabled={busy} onClick={connect}>
                    <Tlt id="settings.memory.connect" />
                </button>,
            )}
        </>
    );
}
