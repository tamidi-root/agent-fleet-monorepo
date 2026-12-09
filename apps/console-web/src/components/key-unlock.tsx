import { getAPI } from "@clairejs/client";
import { Tlt } from "@clairejs/react";
import { useEffect, useState } from "react";
import { Fields } from "ui";

import { type Bytes, type KeyLocker, KeyLockerKind, recoveryCodeBytes, TenantApi, type TenantKeyInfo, unlockTenantKeys } from "common";

import { keepKeys } from "../helpers/keys";
import { evaluatePasskey, passkeysAvailable } from "../helpers/passkey";
import { useStore } from "../store";
import { KeyFrame } from "./key-frame";
import { Loading } from "./loading";

//-- A device without the company key: unlock it once with a passkey or the recovery code (design/encryption-plan.md
//-- §2); it is then kept on this device until sign-out.
export function KeyUnlock({ company, onUnlocked }: { company: { id: string; name: string; keyFingerprint: string }; onUnlocked: () => void }) {
    const email = useStore((store) => store.me?.user.email);
    const [key, setKey] = useState<TenantKeyInfo>();
    const [code, setCode] = useState("");
    const [error, setError] = useState<"wrong" | "passkey">();
    //-- the unlock running, if any
    const [busy, setBusy] = useState<"passkey" | "code">();

    useEffect(() => {
        (async () => setKey((await getAPI(TenantApi).getKey())?.key))();
    }, [company.id]);

    if (!key) {
        return <div className="af-center"><Loading /></div>;
    }

    const passkeys = key.lockers.filter((locker) => locker.kind === KeyLockerKind.PASSKEY && locker.credentialId);
    const recovery = key.lockers.find((locker) => locker.kind === KeyLockerKind.RECOVERY_CODE);

    const unlock = async (locker: KeyLocker, unlockSecret: Bytes) => {
        const keys = await unlockTenantKeys(locker, { unlockSecret, tenantId: company.id, fingerprint: company.keyFingerprint });
        await keepKeys(company.id, keys);
        onUnlocked();
    };

    const withPasskey = async () => {
        if (busy) return;
        setBusy("passkey");
        setError(undefined);
        try {
            const result = await evaluatePasskey(passkeys.flatMap((locker) => (locker.credentialId ? [locker.credentialId] : [])));
            const locker = result && passkeys.find((item) => item.credentialId === result.credentialId);
            if (!result || !locker) throw new Error("No passkey");
            await unlock(locker, result.prf);
        } catch {
            setError("passkey");
        } finally {
            setBusy(undefined);
        }
    };

    const withCode = async () => {
        const secret = recoveryCodeBytes(code);
        if (busy || !recovery) return;
        setBusy("code");
        setError(undefined);
        try {
            if (!secret) throw new Error("Not a recovery code");
            await unlock(recovery, secret);
        } catch {
            setError("wrong");
        } finally {
            setBusy(undefined);
        }
    };

    return (
        <KeyFrame email={email} labelledBy="u-h">
            <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
                <span className="lbl"><Tlt id="keys.label" /></span>
                <h1 id="u-h" className="mono" style={{ margin: 0, fontSize: 26, lineHeight: "32px", fontWeight: 500, letterSpacing: "-0.01em" }}><Tlt id="keys.unlock.title" data={{ company: company.name }} /></h1>
                <p style={{ margin: 0, color: "var(--ink-muted)" }}><Tlt id="keys.unlock.body" /></p>
            </div>
            {passkeys.length > 0 && passkeysAvailable() && (
                <button className="btn primary" type="button" onClick={withPasskey} disabled={!!busy} aria-busy={busy === "passkey"} style={{ alignSelf: "flex-start" }}><Tlt id="keys.unlock.passkey" /></button>
            )}
            <div className="f">
                <label className="lbl" htmlFor="u-code"><Tlt id="keys.unlock.code" /></label>
                <div style={{ display: "flex", gap: 12 }}>
                    <Fields busy={!!busy}>
                        <input className={`in ${error === "wrong" ? "bad" : ""}`} id="u-code" value={code} autoComplete="off" spellCheck={false} placeholder="XXXX-XXXX-…" onChange={(event) => setCode(event.target.value)} onKeyDown={(event) => event.key === "Enter" && withCode()} style={{ flex: 1 }} />
                    </Fields>
                    <button className={`btn secondary ${code.trim() && !busy ? "" : "dis"}`} type="button" aria-disabled={!code.trim() || !!busy} aria-busy={busy === "code"} onClick={withCode}><Tlt id="keys.unlock.submit" /></button>
                </div>
            </div>
            {error && <span role="alert" className="help" style={{ color: "var(--danger)" }}><Tlt id={error === "wrong" ? "keys.unlock.wrong" : "keys.unlock.passkeyFailed"} /></span>}
        </KeyFrame>
    );
}
