import { getAPI } from "@clairejs/client";
import { getText, Tlt } from "@clairejs/react";
import { useNavigator } from "@clairejs/react-web";
import { useEffect, useState } from "react";
import { Fields, Icon } from "ui";

import { createTenantKeys, type KeyLocker, KeyLockerKind, lockTenantKeys, newRecoveryCode, recoveryCodeBytes, SessionApi, TenantApi, UserApi } from "common";

import { KeyFrame } from "../components/key-frame";
import { Loading } from "../components/loading";
import { keepKeys } from "../helpers/keys";
import { notify } from "../helpers/notify";
import { createPasskey, passkeysAvailable } from "../helpers/passkey";
import { getSelectedTenant } from "../helpers/preferences";
import { useDispatch, useStore } from "../store";

type Material = Awaited<ReturnType<typeof createTenantKeys>>;

//-- The last onboarding step (design/encryption-plan.md §2): the tenant key is made here, in the browser; a passkey
//-- (if it supports PRF) and the recovery code each lock a copy of it. The platform gets the public keys and the locked
//-- copies only.
export default function KeySetupPage() {
    const navigator = useNavigator();
    const me = useStore((store) => store.me);
    const dispatchMe = useDispatch((store) => store.me);
    const dispatchCompany = useDispatch((store) => store.company);

    const [company, setCompany] = useState<{ id: string; name: string }>();
    const [material, setMaterial] = useState<Material>();
    const [code] = useState(newRecoveryCode);
    const [step, setStep] = useState<"passkey" | "code">("passkey");
    const [passkey, setPasskey] = useState<KeyLocker>();
    const [noPrf, setNoPrf] = useState(false);
    const [busy, setBusy] = useState(false);
    const [tail, setTail] = useState("");

    useEffect(() => {
        (async () => {
            if (!(await getAPI(SessionApi).hasSession())) {
                navigator.navigate("/login", { replace: true });
                return;
            }
            if (!getSelectedTenant()) {
                navigator.navigate("/welcome", { replace: true });
                return;
            }
            const [current, overview] = await Promise.all([getAPI(UserApi).getCurrentUser(), getAPI(TenantApi).getOverview()]);
            if (current) await dispatchMe(current);
            if (!overview || overview.keyFingerprint) {
                navigator.navigate(overview ? "/company" : "/welcome", { replace: true });
                return;
            }
            setCompany({ id: overview.id, name: overview.name });
            setMaterial(await createTenantKeys());
            if (!passkeysAvailable()) setStep("code");
        })();
    }, []);

    if (!company || !material || !me) {
        return <div className="af-center"><Loading /></div>;
    }

    const lockOptions = { tenantId: company.id, fingerprint: material.publicKeys.fingerprint };

    const addPasskey = async () => {
        if (busy) return;
        setBusy(true);
        try {
            const created = await createPasskey({ id: me.user.id, email: me.user.email, name: me.user.displayName || "" });
            if (created.prf) {
                setPasskey(await lockTenantKeys(material.secret, { kind: KeyLockerKind.PASSKEY, credentialId: created.credentialId, unlockSecret: created.prf, ...lockOptions }));
            } else {
                setNoPrf(true);
            }
            setStep("code");
        } catch {
            //-- cancelled, or no authenticator: stay, the recovery code remains
        } finally {
            setBusy(false);
        }
    };

    const download = () => {
        const text = `${getText(<Tlt id="keys.code.file" data={{ company: company.name }} />)}\n\n${code}\n`;
        const link = document.createElement("a");
        link.href = URL.createObjectURL(new Blob([text], { type: "text/plain" }));
        link.download = "agent-fleet-recovery-code.txt";
        link.click();
        URL.revokeObjectURL(link.href);
    };

    const copy = async () => {
        await window.navigator.clipboard.writeText(code);
        notify({ message: getText(<Tlt id="keys.code.copied" />), kind: "ok" });
    };

    const confirmed = tail.trim().toUpperCase() === code.slice(-4);

    const finish = async () => {
        if (!confirmed || busy) return;
        setBusy(true);
        try {
            const recovery = await lockTenantKeys(material.secret, { kind: KeyLockerKind.RECOVERY_CODE, unlockSecret: recoveryCodeBytes(code)!, ...lockOptions });
            const saved = await getAPI(TenantApi).setKey({ ...material.publicKeys, lockers: passkey ? [passkey, recovery] : [recovery] });
            if (saved?.key) {
                await keepKeys(company.id, material.keys);
                await dispatchCompany(undefined);
                navigator.navigate("/company");
            }
        } finally {
            setBusy(false);
        }
    };

    return (
        <KeyFrame email={me.user.email} labelledBy="k-h">
            <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
                <span aria-hidden="true" style={{ width: 48, height: 48, marginBottom: 8, borderRadius: 4, background: "var(--signal-tint)", color: "var(--signal-text)", display: "flex", alignItems: "center", justifyContent: "center" }}>
                    <Icon name="shield" size={26} />
                </span>
                <span className="lbl"><Tlt id="keys.label" /></span>
                <h1 id="k-h" className="mono" style={{ margin: 0, fontSize: 26, lineHeight: "32px", fontWeight: 500, letterSpacing: "-0.01em" }}>
                    <Tlt id={step === "passkey" ? "keys.setup.title" : "keys.code.title"} />
                </h1>
                <p style={{ margin: 0, color: "var(--ink-muted)" }}><Tlt id={step === "passkey" ? "keys.setup.body" : "keys.code.body"} /></p>
                {step === "passkey" && (
                    <p role="note" style={{ margin: 0, padding: "10px 12px", display: "flex", gap: 10, background: "var(--amber-tint)", color: "var(--amber)", borderRadius: 4, fontSize: 13, lineHeight: "20px" }}>
                        <span style={{ display: "flex", marginTop: 2 }}><Icon name="warning" size={16} /></span>
                        <Tlt id="keys.setup.warning" />
                    </p>
                )}
            </div>

            {step === "passkey" && (
                <div style={{ display: "flex", flexDirection: "column", gap: 12 }}>
                    <span className="help"><Tlt id="keys.setup.passkeyHelp" /></span>
                    <div style={{ display: "flex", gap: 12, flexWrap: "wrap" }}>
                        <button className="btn primary" type="button" onClick={addPasskey} disabled={busy} aria-busy={busy}><Tlt id={busy ? "keys.setup.creating" : "keys.setup.passkey"} /></button>
                        <button className="btn secondary" type="button" onClick={() => setStep("code")} disabled={busy}><Tlt id="keys.setup.skip" /></button>
                    </div>
                </div>
            )}

            {step === "code" && (
                <div style={{ display: "flex", flexDirection: "column", gap: 16 }}>
                    {passkey && <span className="help" style={{ color: "var(--signal-text)" }}><Tlt id="keys.setup.passkeyAdded" /></span>}
                    {noPrf && <div className="lock"><Tlt id="keys.setup.noPrf" /></div>}
                    <div className="res mono" data-testid="recovery-code" style={{ fontSize: 18, lineHeight: "28px", letterSpacing: "0.04em", color: "var(--ink)", textAlign: "center", userSelect: "all" }}>{code}</div>
                    <div style={{ display: "flex", gap: 12 }}>
                        <button className="btn secondary" type="button" onClick={download}><Tlt id="keys.code.download" /></button>
                        <button className="btn secondary" type="button" onClick={copy}><Tlt id="keys.code.copy" /></button>
                    </div>
                    <Fields busy={busy}>
                    <div className="f">
                        <label className="lbl" htmlFor="k-tail"><Tlt id="keys.code.confirm" /></label>
                        <input className={`in ${tail && (confirmed ? "good" : "bad")}`} id="k-tail" value={tail} maxLength={4} autoComplete="off" onChange={(event) => setTail(event.target.value)} onKeyDown={(event) => event.key === "Enter" && finish()} style={{ width: 120 }} />
                    </div>
                    </Fields>
                    <button className={`btn primary ${confirmed && !busy ? "" : "dis"}`} type="button" aria-disabled={!confirmed || busy} aria-busy={busy} onClick={finish} style={{ alignSelf: "flex-end" }}>
                        <Tlt id={busy ? "keys.code.saving" : "keys.code.finish"} />
                    </button>
                </div>
            )}
        </KeyFrame>
    );
}
