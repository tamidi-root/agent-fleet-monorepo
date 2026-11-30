import { getAPI } from "@clairejs/client";
import { Tlt } from "@clairejs/react";
import { useNavigator } from "@clairejs/react-web";
import { useCallback, useEffect, useState } from "react";
import { Brackets, GlyphRain } from "ui";

import { IdentityProvider, SessionApi, TenantMemberRole, UserApi } from "common";

import { GoogleButton } from "../components/google-button";
import { setSelectedTenant } from "../helpers/preferences";
import { useDispatch } from "../store";
import { Loading } from "../components/loading";

import "./login.css";

export default function LoginPage() {
    const navigator = useNavigator();
    const dispatchMe = useDispatch((store) => store.me);
    const dispatchCompany = useDispatch((store) => store.company);
    const [step, setStep] = useState<"loading" | "signin">("loading");
    const [busy, setBusy] = useState(false);

    //-- signed in: straight into the console (one company per person), or set one up when there is none
    const continueSignedIn = useCallback(async () => {
        const current = await getAPI(UserApi).getCurrentUser();

        if (!current) {
            setStep("signin");
            return;
        }

        await dispatchMe(current);

        if (!current.companies.length) {
            navigator.navigate("/welcome", { replace: true });
            return;
        }

        const company = current.companies.find((item) => item.role === TenantMemberRole.OWNER) ?? current.companies[0];
        setSelectedTenant(company.id);
        await dispatchCompany(undefined);
        navigator.navigate("/company", { replace: true });
    }, [dispatchMe, dispatchCompany, navigator]);

    useEffect(() => {
        (async () => {
            if (await getAPI(SessionApi).hasSession()) {
                await continueSignedIn().catch(() => setStep("signin"));
            } else {
                setStep("signin");
            }
        })();
    }, []);

    const onCredential = async (credential: string) => {
        setBusy(true);
        try {
            await getAPI(SessionApi).createSession({ provider: IdentityProvider.GOOGLE, data: [credential] });
            await continueSignedIn();
        } finally {
            setBusy(false);
        }
    };

    return (
        <div className="pg-login" style={{ position: "relative", minHeight: "100vh", background: "var(--bg-000)", color: "var(--ink)", display: "flex", flexDirection: "column", overflow: "hidden" }}>
            <GlyphRain style={{ justifyContent: "space-between", padding: "0 6%" }} />

            <header style={{ position: "relative", maxWidth: 1200, width: "100%", margin: "0 auto", padding: "24px 32px", display: "flex", alignItems: "center", justifyContent: "space-between" }}>
                <a href="/" onClick={(event) => { event.preventDefault(); navigator.navigate("/"); }} style={{ display: "flex", alignItems: "center", gap: 10, textDecoration: "none", color: "var(--ink)" }}>
                    <span style={{ width: 14, height: 14, background: "var(--signal)", borderRadius: 2 }} aria-hidden="true" />
                    <span className="mono" style={{ fontSize: 15, fontWeight: 500 }}>agent_fleet</span>
                </a>
            </header>

            <main style={{ position: "relative", flex: 1, display: "flex", justifyContent: "center", alignItems: "flex-start", padding: "48px 24px 64px" }}>
                <section aria-labelledby="l-h" style={{ position: "relative", width: "100%", maxWidth: 440, background: "var(--bg-200)", border: "1px solid var(--line-100)", borderRadius: 4, padding: 40, display: "flex", flexDirection: "column", gap: 24 }}>
                    <Brackets />

                    {step === "loading" && <div style={{ display: "flex", justifyContent: "center", padding: "24px 0" }}><Loading /></div>}

                    {step === "signin" && (
                        <div style={{ display: "flex", flexDirection: "column", gap: 24 }}>
                            <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
                                <span className="lbl"><Tlt id="login.label" /></span>
                                <h1 id="l-h" className="mono" style={{ margin: 0, fontSize: 26, lineHeight: "32px", fontWeight: 500, letterSpacing: "-0.01em" }}><Tlt id="login.title" /></h1>
                                <p style={{ margin: 0, color: "var(--ink-muted)" }}><Tlt id="login.body" /></p>
                            </div>
                            <GoogleButton onCredential={onCredential} busy={busy} />
                            <p className="help" style={{ margin: 0 }}><Tlt id="login.firstTime" /></p>
                        </div>
                    )}

                </section>
            </main>

            <footer style={{ position: "relative", padding: "24px 32px", display: "flex", justifyContent: "center", gap: 24, font: '400 12px "JetBrains Mono", monospace' }}>
                <a href="/terms" onClick={(event) => { event.preventDefault(); navigator.navigate("/terms"); }} style={{ color: "var(--ink-faint)" }}><Tlt id="login.terms" /></a>
                <a href="/privacy" onClick={(event) => { event.preventDefault(); navigator.navigate("/privacy"); }} style={{ color: "var(--ink-faint)" }}><Tlt id="login.privacy" /></a>
                <a href="#" style={{ color: "var(--ink-faint)" }}><Tlt id="login.status" /></a>
            </footer>
        </div>
    );
}
