import { getAPI } from "@clairejs/client";
import { getText, Tlt } from "@clairejs/react";
import { useRef, useState } from "react";

import { CompanySettingsApi, MemoryProvider, MemoryStatus, type MemoryTestResponse, RealtimeEventType, type SettingsMemory } from "common";

import { notify } from "../helpers/notify";
import { useRealtime } from "../helpers/realtime";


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

//-- The company's AWS storage, through the quick-create link: the AWS console opens with the stack filled in (region,
//-- bucket, KMS key can be changed there), AWS creates the role and bucket, and the stack reports back. The storage then
//-- becomes the default for agents set up from now on.
export function AwsSetup({ memory, onChange }: { memory: SettingsMemory; onChange: (memory: SettingsMemory) => void }) {
    //-- `checked`: the default storage's access test time when the link was made; the stack's report changes it
    const [link, setLink] = useState<{ url: string; checked?: number }>();
    const [busy, setBusy] = useState(false);
    const changed = useRef(onChange);
    changed.current = onChange;

    //-- while AWS creates the stack: its report saves the storage with a fresh access test, and arrives as a live event
    useRealtime(
        [RealtimeEventType.MEMORY_SETTING],
        async () => {
            const next = await getAPI(CompanySettingsApi).getMemory();
            if (link && next?.provider === MemoryProvider.AWS && next.status === MemoryStatus.ACTIVE && next.verifiedAt !== link.checked) {
                notify({ message: getText(<Tlt id="settings.memory.connected" data={{ bucket: next.bucket || "" }} />), kind: "ok" });
                setLink(undefined);
                changed.current(next);
            }
        },
        undefined,
        !!link,
    );

    const connect = async () => {
        if (busy) return;
        setBusy(true);
        try {
            const response = await getAPI(CompanySettingsApi).connectAws();
            if (response) {
                setLink({ url: response.url, checked: memory.provider === MemoryProvider.AWS ? memory.verifiedAt : undefined });
                window.open(response.url, "_blank", "noopener");
            }
        } finally {
            setBusy(false);
        }
    };

    if (!memory.connectAvailable) {
        return <p className="help"><Tlt id="settings.memory.connectUnavailable" /></p>;
    }

    if (link) {
        return (
            <div style={{ display: "flex", flexDirection: "column", gap: 12, padding: "14px 16px", background: "var(--bg-100)", border: "1px solid var(--line-100)", borderRadius: 4 }}>
                <span className="lbl" role="status"><Tlt id="settings.memory.waiting.title" /></span>
                <p className="help"><Tlt id="settings.memory.waiting.help" /></p>
                <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
                    <a className="btn secondary sm" href={link.url} target="_blank" rel="noopener noreferrer"><Tlt id="settings.memory.waiting.open" /></a>
                    <button className="btn secondary sm" type="button" onClick={() => copy(link.url, getText(<Tlt id="settings.memory.waiting.copied" />))}><Tlt id="settings.memory.waiting.copy" /></button>
                    <button className="btn ghost sm" type="button" onClick={() => setLink(undefined)}><Tlt id="settings.memory.cancel" /></button>
                </div>
            </div>
        );
    }

    return (
        <>
            <p className="help"><Tlt id="settings.memory.connectNote" /></p>
            <div style={{ display: "flex", justifyContent: "flex-end" }}>
                <button className="btn primary sm" type="button" disabled={busy} aria-busy={busy} onClick={connect}><Tlt id="settings.memory.connect" /></button>
            </div>
        </>
    );
}
