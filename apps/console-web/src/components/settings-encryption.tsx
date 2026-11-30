import { getAPI } from "@clairejs/client";
import { getText, Tlt } from "@clairejs/react";
import { useEffect, useState } from "react";

import { AgentKeyApi, type AgentKeyInfo, AgentKeyStatus, KeyLockerKind, lockTenantKeys, openTenantKeyLocker, recoveryCodeBytes, TenantApi, type TenantKeyInfo } from "common";

import { unlockedKeys, unlockedTenantId } from "../helpers/keys";
import { AgentKeyConfirm } from "./agent-key-confirm";
import { notify } from "../helpers/notify";
import { createPasskey, passkeysAvailable } from "../helpers/passkey";
import { useStore } from "../store";

//-- Settings → Encryption key (design/encryption-plan.md §2): the company key's fingerprint (what each computer pins),
//-- how it can be unlocked, and the agents' keys. Adding a passkey opens the key with the recovery code and locks it
//-- again for the new passkey; the browser's own copy can't be read out for that.
export function EncryptionSection() {
    const me = useStore((store) => store.me);
    const [key, setKey] = useState<TenantKeyInfo>();
    const [agentKeys, setAgentKeys] = useState<AgentKeyInfo[]>([]);
    const [adding, setAdding] = useState(false);
    const [code, setCode] = useState("");
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState<"wrong" | "noPrf">();

    const load = async () => {
        const [current, keys] = await Promise.all([getAPI(TenantApi).getKey(), getAPI(AgentKeyApi).listKeys()]);
        setKey(current?.key);
        setAgentKeys(keys?.keys || []);
    };

    useEffect(() => {
        void load();
    }, []);

    if (!key) return null;

    const passkeys = key.lockers.filter((locker) => locker.kind === KeyLockerKind.PASSKEY).length;
    const fingerprint = unlockedKeys().id;

    const addPasskey = async () => {
        const secret = recoveryCodeBytes(code);
        const recovery = key.lockers.find((locker) => locker.kind === KeyLockerKind.RECOVERY_CODE);
        if (busy || !recovery || !me) return;
        setBusy(true);
        setError(undefined);
        try {
            const options = { tenantId: unlockedTenantId(), fingerprint };
            let material;
            try {
                if (!secret) throw new Error("Not a recovery code");
                material = await openTenantKeyLocker(recovery, { unlockSecret: secret, ...options });
            } catch {
                setError("wrong");
                return;
            }
            const created = await createPasskey({ id: me.user.id, email: me.user.email, name: me.user.displayName || "" });
            if (!created.prf) {
                setError("noPrf");
                return;
            }
            const locker = await lockTenantKeys(material, { kind: KeyLockerKind.PASSKEY, credentialId: created.credentialId, unlockSecret: created.prf, ...options });
            const saved = await getAPI(TenantApi).addKeyLocker({ locker });
            if (saved?.key) {
                setKey(saved.key);
                setAdding(false);
                setCode("");
                notify({ message: getText(<Tlt id="settings.keys.passkeyAdded" />), kind: "ok" });
            }
        } catch {
            //-- the passkey prompt was cancelled
        } finally {
            setBusy(false);
        }
    };

    return (
        <section className="panel" aria-labelledby="ek-h">
            <div className="ph">
                <div style={{ display: "flex", flexDirection: "column", gap: 4 }}>
                    <h2 id="ek-h" className="mono" style={{ margin: 0, fontSize: 17, lineHeight: "24px", fontWeight: 500 }}><Tlt id="settings.keys.title" /></h2>
                    <p className="help"><Tlt id="settings.keys.help" /></p>
                </div>
            </div>
            <div className="kv">
                <span><Tlt id="settings.keys.fingerprint" /></span>
                <span className="mono" data-testid="key-fingerprint" style={{ fontSize: 12, wordBreak: "break-all" }}>{fingerprint}</span>
            </div>
            <div className="kv">
                <span><Tlt id="settings.keys.unlock" /></span>
                <span><Tlt id={passkeys ? "settings.keys.methods" : "settings.keys.codeOnly"} data={{ count: String(passkeys) }} /></span>
            </div>
            {passkeysAvailable() && !adding && (
                <button className="btn secondary" type="button" onClick={() => setAdding(true)} style={{ alignSelf: "flex-start" }}><Tlt id="settings.keys.addPasskey" /></button>
            )}
            {adding && (
                <div className="f" style={{ display: "flex", flexDirection: "column", gap: 8 }}>
                    <label className="lbl" htmlFor="ek-code"><Tlt id="settings.keys.confirmCode" /></label>
                    <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
                        <input className="in mono" id="ek-code" value={code} autoComplete="off" spellCheck={false} onChange={(event) => setCode(event.target.value)} style={{ flex: "1 1 280px" }} />
                        <button className="btn ghost" type="button" onClick={() => { setAdding(false); setError(undefined); }}><Tlt id="settings.keys.cancel" /></button>
                        <button className="btn primary" type="button" onClick={addPasskey} disabled={!code.trim() || busy}><Tlt id="settings.keys.createPasskey" /></button>
                    </div>
                    {error && <span role="alert" className="help" style={{ color: "var(--danger)" }}><Tlt id={error === "wrong" ? "settings.keys.wrongCode" : "settings.keys.noPrf"} /></span>}
                </div>
            )}
            <div style={{ display: "flex", flexDirection: "column", gap: 4 }}>
                <span className="lbl"><Tlt id="settings.keys.agents" /></span>
                {!agentKeys.length && <p className="meta" style={{ margin: 0 }}><Tlt id="settings.keys.noAgents" /></p>}
                {agentKeys.map((agentKey) => (
                    <div key={agentKey.id} style={{ display: "flex", flexDirection: "column", gap: 8 }}>
                        <div className="kv">
                            <span>{agentKey.agentName} · <span className="mono" style={{ fontSize: 12 }}>{agentKey.computerName}</span></span>
                            <span className={`b ${agentKey.status === AgentKeyStatus.ACTIVE ? "okb" : "idle"}`}><span className="d" /><Tlt id={`settings.keys.status.${agentKey.status}`} /></span>
                        </div>
                        {agentKey.status === AgentKeyStatus.PENDING && <AgentKeyConfirm agentId={agentKey.agentId} agentName={agentKey.agentName} computerName={agentKey.computerName} onConfirmed={load} />}
                    </div>
                ))}
            </div>
        </section>
    );
}
