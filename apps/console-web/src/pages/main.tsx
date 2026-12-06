import { AbstractTokenManager } from "@clairejs/client";
import { getServiceProvider } from "@clairejs/core";
import { getText, Tlt, useLanguage } from "@clairejs/react";
import { useNavigator } from "@clairejs/react-web";
import { useEffect, useState } from "react";
import { Brackets, GlyphRain, Icon } from "ui";

import { applyTheme, getTheme, saveLanguage, type Theme } from "../helpers/preferences";

import "./main.css";

const DOCS_URL = "https://github.com/tamidi-root/agent-fleet-monorepo/blob/main/docs/ai-agent-fleet-design.md";
const REPO_URL = "https://github.com/tamidi-root/agent-fleet-monorepo";

const BOOT = [
    ["identity", "s3"],
    ["gateway", "litellm proxy"],
    ["sandbox", "docker host · online"],
] as const;

const STEPS = ["hire", "computers", "work"] as const;

const YEAR = String(new Date().getFullYear());

export default function HomePage() {
    const navigator = useNavigator();
    //-- a session kept on this device: /login takes it straight into the console
    const [signedIn, setSignedIn] = useState(false);
    useEffect(() => {
        void getServiceProvider()
            .getInjector()
            .resolve(AbstractTokenManager)
            .getAccessToken()
            .then((token) => setSignedIn(!!token?.token));
    }, []);
    const go = (path: string) => (event: React.MouseEvent) => {
        event.preventDefault();
        navigator.navigate(path);
    };
    const toLogin = go("/login");
    const [language, setLanguage] = useLanguage();
    const [theme, setTheme] = useState<Theme>(getTheme());

    const toggleTheme = () => {
        const next = theme === "dark" ? "light" : "dark";
        applyTheme(next);
        setTheme(next);
    };

    const toggleLanguage = () => {
        const next = language === "vi" ? "en" : "vi";
        saveLanguage(next);
        setLanguage(next);
    };

    return (
        <div className="pg-main" style={{ position: "relative", minHeight: "100vh", background: "var(--bg-000)", color: "var(--ink)", overflow: "hidden" }}>
            <GlyphRain style={{ justifyContent: "flex-end", gap: 28, paddingRight: 40, opacity: 0.07 }} />

            <header style={{ position: "relative", maxWidth: 1200, margin: "0 auto", padding: "24px 32px", display: "flex", alignItems: "center", justifyContent: "space-between", gap: 16, flexWrap: "wrap" }}>
                <a href="/" style={{ display: "flex", alignItems: "center", gap: 10, textDecoration: "none", color: "var(--ink)" }}>
                    <span style={{ width: 14, height: 14, background: "var(--signal)", borderRadius: 2 }} aria-hidden="true" />
                    <span style={{ display: "flex", flexDirection: "column", gap: 2 }}>
                        <span className="mono" style={{ fontSize: 15, lineHeight: "18px", fontWeight: 500, letterSpacing: "-0.01em" }}>Agent Team</span>
                        <span className="mono" style={{ fontSize: 11, lineHeight: "14px", color: "var(--ink-muted)" }}><Tlt id="home.tagline" /></span>
                    </span>
                </a>
                <nav aria-label="Site" style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
                    <a className="btn ghost site-link" href={DOCS_URL} target="_blank" rel="noreferrer"><Tlt id="home.nav.docs" /></a>
                    <a className="btn ghost site-link" href={REPO_URL} target="_blank" rel="noreferrer">GitHub</a>
                    <button
                        type="button"
                        className="btn ghost ib"
                        aria-label={getText(<Tlt id={theme === "dark" ? "shell.theme.toLight" : "shell.theme.toDark"} />)}
                        title={getText(<Tlt id={theme === "dark" ? "shell.theme.light" : "shell.theme.dark"} />)}
                        onClick={toggleTheme}>
                        <Icon name={theme === "dark" ? "moon" : "sun"} size={18} />
                    </button>
                    <button type="button" className="btn ghost ib" aria-label={getText(<Tlt id="shell.language.switch" />)} title={getText(<Tlt id="shell.language.other" />)} onClick={toggleLanguage}>
                        {language === "vi" ? "VI" : "EN"}
                    </button>
                    <a className="btn secondary" href="/login" onClick={toLogin} style={{ height: 36 }}><Tlt id={signedIn ? "home.nav.console" : "home.nav.signIn"} /></a>
                </nav>
            </header>

            <main style={{ position: "relative", maxWidth: 1200, margin: "0 auto", padding: "64px 32px 48px", display: "flex", flexWrap: "wrap", gap: 48, alignItems: "center" }}>
                <section style={{ flex: "1 1 460px", minWidth: 0, display: "flex", flexDirection: "column", gap: 24 }}>
                    <span className="lbl"><Tlt id="home.hero.label" /></span>
                    <h1 className="mono" style={{ margin: 0, fontSize: 44, lineHeight: "48px", fontWeight: 500, letterSpacing: "-0.02em" }}><Tlt id="home.hero.title" /></h1>
                    <p style={{ margin: 0, maxWidth: 480, fontSize: 16, lineHeight: "26px", color: "var(--ink-muted)" }}><Tlt id="home.hero.body" /></p>
                    <div className="cta" style={{ display: "flex", gap: 12, flexWrap: "wrap", alignItems: "center" }}>
                        <a className="btn primary" href="/login" onClick={toLogin}>
                            <Icon name="arrow" strokeWidth={2} />
                            <Tlt id={signedIn ? "home.nav.console" : "home.hero.google"} />
                        </a>
                        <a className="btn ghost" href={DOCS_URL} target="_blank" rel="noreferrer"><Tlt id="home.hero.notes" /></a>
                    </div>
                    <p style={{ margin: 0, fontSize: 13, lineHeight: "20px", color: "var(--ink-faint)" }}><Tlt id="home.hero.owner" /></p>
                </section>

                <section aria-label="After sign-in" style={{ position: "relative", flex: "1 1 480px", minWidth: 0, background: "var(--bg-100)", border: "1px solid var(--line-100)", borderRadius: 4, padding: 28 }}>
                    <Brackets />
                    <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", paddingBottom: 14, borderBottom: "1px solid var(--line-100)" }}>
                        <span className="lbl"><Tlt id="home.boot.label" /></span>
                        <span className="mono" style={{ fontSize: 12, color: "var(--ink-faint)" }}>yourcompany</span>
                    </div>
                    <pre className="mono" style={{ margin: "18px 0 0", fontSize: 13, lineHeight: "24px", color: "var(--ink)", whiteSpace: "pre-wrap" }}>
                        {"> boot fleet yourcompany\n"}
                        {BOOT.map(([key, value]) => (
                            <span key={key}>
                                <span className="ok">[ok]</span> <Tlt id={`home.boot.${key}`} /> {value}
                                {"\n"}
                            </span>
                        ))}
                        {(["secretary", "computer", "order"] as const).map((key) => (
                            <span key={key}>
                                <span className="wait">[  ]</span> <Tlt id={`home.boot.${key}`} />
                                {"\n"}
                            </span>
                        ))}
                    </pre>
                    <div style={{ marginTop: 22, paddingTop: 18, borderTop: "1px solid var(--line-100)", display: "flex", flexDirection: "column", gap: 10 }}>
                        <span className="lbl"><Tlt id="home.org.label" /></span>
                        <div style={{ display: "flex", flexWrap: "wrap", gap: 8, alignItems: "center", fontSize: 13 }}>
                            <span className="mono" style={{ padding: "4px 10px", border: "1px solid var(--line-200)", borderRadius: 2 }}><Tlt id="home.org.you" /></span>
                            <span className="mono" style={{ color: "var(--ink-faint)" }}>→</span>
                            <span style={{ padding: "4px 10px", background: "var(--signal-tint)", color: "var(--signal-text)", borderRadius: 2 }}><span className="mono"><Tlt id="home.org.secretary" /></span> · Lisa</span>
                            <span className="mono" style={{ color: "var(--ink-faint)" }}>→</span>
                            <span style={{ padding: "4px 10px", background: "var(--bg-300)", borderRadius: 2 }}><span className="mono"><Tlt id="home.org.pm" /></span> · Nathan</span>
                            <span className="mono" style={{ color: "var(--ink-faint)" }}>→</span>
                            <span style={{ padding: "4px 10px", background: "var(--bg-300)", borderRadius: 2 }}><span className="mono"><Tlt id="home.org.eng" /></span> · Alex, Chris</span>
                        </div>
                    </div>
                </section>
            </main>

            <section aria-label="Onboarding steps" style={{ position: "relative", maxWidth: 1200, margin: "0 auto", padding: "24px 32px 64px" }}>
                <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(260px, 1fr))", gap: 1, background: "var(--line-100)", border: "1px solid var(--line-100)", borderRadius: 4, overflow: "hidden" }}>
                    {STEPS.map((step, index) => (
                        <div key={step} style={{ background: "var(--bg-100)", padding: 24, display: "flex", flexDirection: "column", gap: 8 }}>
                            <span className="mono" style={{ fontSize: 12, color: "var(--signal-text)" }}>0{index + 1}</span>
                            <h2 className="mono" style={{ margin: 0, fontSize: 17, lineHeight: "24px", fontWeight: 500 }}><Tlt id={`home.steps.${step}.title`} /></h2>
                            <p style={{ margin: 0, fontSize: 13, lineHeight: "20px", color: "var(--ink-muted)" }}><Tlt id={`home.steps.${step}.body`} /></p>
                        </div>
                    ))}
                </div>
            </section>

            <footer style={{ position: "relative", borderTop: "1px solid var(--line-100)" }}>
                <div style={{ maxWidth: 1200, margin: "0 auto", padding: "20px 32px", display: "flex", justifyContent: "space-between", alignItems: "center", gap: 16, flexWrap: "wrap", fontSize: 12, color: "var(--ink-faint)" }}>
                    <span className="mono"><Tlt id="home.footer.company" data={{ year: YEAR }} /></span>
                    <div style={{ display: "flex", gap: 20, flexWrap: "wrap" }}>
                        <nav aria-label={getText(<Tlt id="home.footer.resources" />)} className="mono" style={{ display: "flex", gap: 20 }}>
                            <a className="legal" href={DOCS_URL} target="_blank" rel="noreferrer"><Tlt id="home.nav.docs" /></a>
                            <a className="legal" href={REPO_URL} target="_blank" rel="noreferrer">GitHub</a>
                        </nav>
                        <nav aria-label="Legal" className="mono" style={{ display: "flex", gap: 20 }}>
                            <a className="legal" href="/terms" onClick={go("/terms")}><Tlt id="home.footer.terms" /></a>
                            <a className="legal" href="/privacy" onClick={go("/privacy")}><Tlt id="home.footer.privacy" /></a>
                        </nav>
                    </div>
                </div>
            </footer>
        </div>
    );
}
