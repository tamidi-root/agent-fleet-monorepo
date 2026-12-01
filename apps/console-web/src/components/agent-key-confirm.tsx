import { getText, Tlt } from "@clairejs/react";
import { useState } from "react";

import { confirmAgentKey } from "../helpers/key-sync";
import { notify } from "../helpers/notify";

//-- Confirm an agent's new key with the pairing code fleet-host shows on its computer (design/encryption-plan.md §10):
//-- the code reaches the console through the owner, not the platform, so only the key made on that computer gets the
//-- company key's endorsement and, with it, access to what the agent should read.
export function AgentKeyConfirm({ agentId, agentName, computerName, onConfirmed }: { agentId: string; agentName: string; computerName: string; onConfirmed: () => void }) {
    const [code, setCode] = useState("");
    const [error, setError] = useState<"mismatch" | "format">();
    const [busy, setBusy] = useState(false);
    const id = `pc-${agentId}`;

    const confirm = async () => {
        if (!code.trim() || busy) return;
        setBusy(true);
        setError(undefined);
        try {
            const result = await confirmAgentKey(agentId, code);
            if (result === "confirmed") {
                notify({ message: getText(<Tlt id="keys.confirm.done" data={{ name: agentName }} />), kind: "ok" });
                setCode("");
                onConfirmed();
            } else {
                setError(result);
            }
        } finally {
            setBusy(false);
        }
    };

    return (
        <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
            <label className="lbl" htmlFor={id}><Tlt id="keys.confirm.label" data={{ name: agentName }} /></label>
            <span className="help"><Tlt id="keys.confirm.help" data={{ name: agentName, computer: computerName }} /> <code className="mono">sudo fleet-host status</code></span>
            <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
                <input className="in" id={id} value={code} placeholder="XXXX-XXXX-XXXX" autoComplete="off" spellCheck={false} onChange={(event) => setCode(event.target.value)} onKeyDown={(event) => event.key === "Enter" && confirm()} style={{ flex: "0 1 220px", height: 36, fontFamily: '"JetBrains Mono", monospace', letterSpacing: "0.04em" }} />
                {/* the same height as the field */}
                <button className="btn primary" type="button" onClick={confirm} disabled={!code.trim() || busy} style={{ height: 36 }}><Tlt id="keys.confirm.submit" /></button>
            </div>
            {error && <span role="alert" className="help" style={{ color: "var(--danger)" }}><Tlt id={error === "format" ? "keys.confirm.format" : "keys.confirm.mismatch"} data={{ computer: computerName }} /></span>}
        </div>
    );
}
