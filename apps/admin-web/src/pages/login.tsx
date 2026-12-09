import { getAPI } from "@clairejs/client";
import { Tlt } from "@clairejs/react";
import { useNavigator } from "@clairejs/react-web";
import { useEffect, useState } from "react";
import { Brackets, GlyphRain } from "ui";

import { AdminSessionApi } from "common";

import { GoogleButton } from "../components/google-button";
import { signOut } from "../helpers/session";
import { useDispatch } from "../store";

import "./login.css";

//-- Platform admin sign-in. Separate from the console: only the Google account set as
//-- SystemSetting.ADMIN_EMAIL gets a session; no company or console user is involved.
export default function LoginPage() {
    const navigator = useNavigator();
    const dispatchAdmin = useDispatch((store) => store.admin);
    const [busy, setBusy] = useState(false);
    const [signingOut, setSigningOut] = useState(false);
    const [rejected, setRejected] = useState<string>();

    useEffect(() => {
        (async () => {
            if (await getAPI(AdminSessionApi).hasSession()) {
                navigator.navigate("/", { replace: true });
            }
        })();
    }, []);

    const onCredential = async (credential: string) => {
        if (busy) return;
        setBusy(true);
        try {
            const result = await getAPI(AdminSessionApi).createSession({ idToken: credential });
            if (result?.accessToken && result.email) {
                await dispatchAdmin({ email: result.email });
                navigator.navigate("/");
            } else {
                setRejected(result?.email || "");
            }
        } finally {
            setBusy(false);
        }
    };

    return (
        <div className="pg-login" style={{ position: "relative", minHeight: "100vh", background: "var(--bg-000)", color: "var(--ink)", display: "flex", flexDirection: "column", overflow: "hidden" }}>
            <GlyphRain style={{ justifyContent: "space-between", padding: "0 6%" }} />

            <header style={{ position: "relative", maxWidth: 1200, width: "100%", margin: "0 auto", padding: "24px 32px", display: "flex", alignItems: "center", gap: 12 }}>
                <span style={{ display: "flex", alignItems: "center", gap: 10 }}>
                    <span style={{ width: 14, height: 14, background: "var(--signal)", borderRadius: 2 }} aria-hidden="true" />
                    <span className="mono" style={{ fontSize: 15, fontWeight: 500 }}>Agent Team</span>
                </span>
                <span className="b" style={{ background: "var(--amber-tint)", color: "var(--amber)" }}>
                    <span className="d" />
                    <Tlt id="login.badge" />
                </span>
            </header>

            <main style={{ position: "relative", flex: 1, display: "flex", justifyContent: "center", alignItems: "flex-start", padding: "48px 24px 64px" }}>
                <section aria-labelledby="l-h" style={{ position: "relative", width: "100%", maxWidth: 440, background: "var(--bg-200)", border: "1px solid var(--line-100)", borderRadius: 4, padding: 40, display: "flex", flexDirection: "column", gap: 24 }}>
                    <Brackets />

                    {rejected === undefined ? (
                        <div style={{ display: "flex", flexDirection: "column", gap: 24 }}>
                            <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
                                <span className="lbl"><Tlt id="login.label" /></span>
                                <h1 id="l-h" className="mono" style={{ margin: 0, fontSize: 26, lineHeight: "32px", fontWeight: 500, letterSpacing: "-0.01em" }}><Tlt id="login.title" /></h1>
                                <p style={{ margin: 0, color: "var(--ink-muted)" }}><Tlt id="login.body" /></p>
                            </div>
                            <GoogleButton onCredential={onCredential} busy={busy} />
                            <p className="help" style={{ margin: 0 }}><Tlt id="login.help" /></p>
                        </div>
                    ) : (
                        <div style={{ display: "flex", flexDirection: "column", gap: 20 }}>
                            <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
                                <span className="lbl"><Tlt id="login.signedInAs" data={{ email: rejected }} /></span>
                                <h1 id="l-h" className="mono" style={{ margin: 0, fontSize: 26, lineHeight: "32px", fontWeight: 500, letterSpacing: "-0.01em" }}><Tlt id="login.denied.title" /></h1>
                                <p style={{ margin: 0, color: "var(--ink-muted)" }}><Tlt id="login.denied.body" /></p>
                            </div>
                            <div style={{ paddingTop: 16, borderTop: "1px solid var(--line-100)" }}>
                                <button
                                    className="btn ghost"
                                    type="button"
                                    disabled={signingOut}
                                    aria-busy={signingOut}
                                    onClick={async () => {
                                        if (signingOut) return;
                                        setSigningOut(true);
                                        try {
                                            await signOut();
                                            setRejected(undefined);
                                        } finally {
                                            setSigningOut(false);
                                        }
                                    }}
                                    style={{ width: "auto", height: 36, padding: "0 4px", fontSize: 12 }}>
                                    <Tlt id="login.another" />
                                </button>
                            </div>
                        </div>
                    )}
                </section>
            </main>
        </div>
    );
}
