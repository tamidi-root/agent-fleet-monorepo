import { Tlt } from "@clairejs/react";
import { useNavigator } from "@clairejs/react-web";
import type { ReactNode } from "react";
import { Brackets } from "ui";

import { signOut } from "../helpers/session";
import { useDispatch } from "../store";

import "../pages/tenant-onboarding.css";

//-- The onboarding look for the key screens (setup at the end of onboarding, unlock on a new device).
export function KeyFrame({ email, labelledBy, children }: { email?: string; labelledBy: string; children: ReactNode }) {
    const navigator = useNavigator();
    const dispatchMe = useDispatch((store) => store.me);
    const dispatchCompany = useDispatch((store) => store.company);

    return (
        <div className="pg-tenant-onboarding" style={{ minHeight: "100vh", background: "var(--bg-000)", color: "var(--ink)", display: "flex", flexDirection: "column" }}>
            <header style={{ borderBottom: "1px solid var(--line-100)", background: "var(--bg-100)" }}>
                <div className="kf-bar" style={{ maxWidth: 1200, margin: "0 auto", display: "flex", alignItems: "center", justifyContent: "space-between", gap: 16, flexWrap: "wrap" }}>
                    <span style={{ display: "flex", alignItems: "center", gap: 10 }}>
                        <span style={{ width: 12, height: 12, background: "var(--signal)", borderRadius: 2 }} aria-hidden="true" />
                        <span className="mono" style={{ fontSize: 14, fontWeight: 500 }}>Agent Team</span>
                    </span>
                    <span style={{ display: "flex", alignItems: "center", gap: 12 }}>
                        {email && <span className="mono" style={{ fontSize: 12, color: "var(--ink-muted)" }}>{email}</span>}
                        <a
                            href="/login"
                            onClick={async (event) => {
                                event.preventDefault();
                                await signOut();
                                await dispatchMe(undefined);
                                await dispatchCompany(undefined);
                                navigator.navigate("/login");
                            }}
                            style={{ font: '500 12px "JetBrains Mono", monospace', color: "var(--ink-muted)" }}>
                            <Tlt id="keys.signOut" />
                        </a>
                    </span>
                </div>
            </header>
            <main className="kf-main" style={{ flex: 1, display: "flex", justifyContent: "center" }}>
                <section className="kf-card" aria-labelledby={labelledBy} style={{ position: "relative", width: "100%", maxWidth: 600, background: "var(--bg-200)", border: "1px solid var(--line-100)", borderRadius: 4, display: "flex", flexDirection: "column", gap: 24, alignSelf: "flex-start" }}>
                    <Brackets />
                    {children}
                </section>
            </main>
        </div>
    );
}
