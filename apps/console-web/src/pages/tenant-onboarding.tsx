import { getAPI } from "@clairejs/client";
import { Tlt } from "@clairejs/react";
import { useNavigator } from "@clairejs/react-web";
import { useEffect, useState } from "react";
import { Brackets, Icon } from "ui";

import { type DomainCheckResult, normalizeDomain, SessionApi, TenantApi, UserApi } from "common";

import { setSelectedTenant } from "../helpers/preferences";
import { signOut } from "../helpers/session";
import { useDispatch, useStore } from "../store";

import "./tenant-onboarding.css";

type DomainStatus = "idle" | "checking" | "ok" | "bad" | "taken" | "empty";

const statusOf = (result: DomainCheckResult): DomainStatus =>
    !result.valid || !result.mx.length ? "bad" : result.taken ? "taken" : "ok";

export default function TenantOnboardingPage() {
    const navigator = useNavigator();
    const me = useStore((store) => store.me);
    const dispatchMe = useDispatch((store) => store.me);
    const dispatchCompany = useDispatch((store) => store.company);

    const [name, setName] = useState("");
    const [domain, setDomain] = useState("");
    const [status, setStatus] = useState<DomainStatus>("idle");
    const [result, setResult] = useState<DomainCheckResult>();
    const [confirmed, setConfirmed] = useState(false);
    const [creating, setCreating] = useState(false);

    useEffect(() => {
        (async () => {
            if (!(await getAPI(SessionApi).hasSession())) {
                navigator.navigate("/login", { replace: true });
                return;
            }
            const current = await getAPI(UserApi).getCurrentUser();
            if (current) {
                await dispatchMe(current);
                //-- one company per person: someone who has one goes straight to it
                if (current.companies.length) {
                    setSelectedTenant(current.companies[0].id);
                    navigator.navigate("/company", { replace: true });
                }
            }
        })();
    }, []);

    const shownDomain = normalizeDomain(domain);
    const ready = status === "ok" && confirmed && name.trim().length > 0;
    const hint =
        status === "bad" || status === "taken"
            ? "onboarding.hint.fix"
            : status === "ok" && !confirmed
              ? "onboarding.hint.terms"
              : ready
                ? "onboarding.hint.ready"
                : status === "ok"
                  ? "onboarding.hint.name"
                  : "onboarding.hint.check";

    const check = async () => {
        if (!shownDomain) {
            setStatus("empty");
            return;
        }
        setStatus("checking");
        try {
            const checked = await getAPI(TenantApi).checkDomain({ domain: shownDomain });
            setResult(checked);
            setStatus(checked ? statusOf(checked) : "bad");
        } catch (err) {
            setStatus("idle");
            throw err;
        }
    };

    const create = async () => {
        if (!ready || creating) return;
        setCreating(true);
        try {
            const company = await getAPI(TenantApi).createTenant({ name: name.trim(), emailDomain: shownDomain, acceptTerms: true });
            if (company) {
                setSelectedTenant(company.id);
                await dispatchCompany(undefined);
                //-- last step: the company's encryption key
                navigator.navigate("/welcome/key");
            }
        } finally {
            setCreating(false);
        }
    };

    return (
        <div className="pg-tenant-onboarding" style={{ minHeight: "100vh", background: "var(--bg-000)", color: "var(--ink)", display: "flex", flexDirection: "column" }}>
            <header style={{ borderBottom: "1px solid var(--line-100)", background: "var(--bg-100)" }}>
                <div style={{ maxWidth: 1200, margin: "0 auto", padding: "16px 32px", display: "flex", alignItems: "center", justifyContent: "space-between", gap: 16, flexWrap: "wrap" }}>
                    <span style={{ display: "flex", alignItems: "center", gap: 10 }}>
                        <span style={{ width: 12, height: 12, background: "var(--signal)", borderRadius: 2 }} aria-hidden="true" />
                        <span className="mono" style={{ fontSize: 14, fontWeight: 500 }}>agent_fleet</span>
                    </span>
                    <span style={{ display: "flex", alignItems: "center", gap: 12 }}>
                        <span className="mono" style={{ fontSize: 12, color: "var(--ink-muted)" }}>{me?.user.email}</span>
                        <a
                            href="/login"
                            onClick={async (event) => {
                                event.preventDefault();
                                await signOut();
                                await dispatchMe(undefined);
                                navigator.navigate("/login");
                            }}
                            style={{ font: '500 12px "JetBrains Mono", monospace', color: "var(--ink-muted)" }}>
                            <Tlt id="onboarding.signOut" />
                        </a>
                    </span>
                </div>
            </header>

            <main style={{ flex: 1, display: "flex", justifyContent: "center", padding: "64px 24px" }}>
                <section aria-labelledby="t-h" style={{ position: "relative", width: "100%", maxWidth: 600, background: "var(--bg-200)", border: "1px solid var(--line-100)", borderRadius: 4, padding: 40, display: "flex", flexDirection: "column", gap: 28, alignSelf: "flex-start" }}>
                    <Brackets />

                    <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
                        <span className="lbl"><Tlt id="onboarding.label" /></span>
                        <h1 id="t-h" className="mono" style={{ margin: 0, fontSize: 26, lineHeight: "32px", fontWeight: 500, letterSpacing: "-0.01em" }}><Tlt id="onboarding.title" /></h1>
                        <p style={{ margin: 0, color: "var(--ink-muted)" }}><Tlt id="onboarding.body" /></p>
                    </div>

                    <div className="f">
                        <label className="lbl" htmlFor="tn"><Tlt id="onboarding.name" /></label>
                        <input className="in" id="tn" value={name} onChange={(event) => setName(event.target.value)} placeholder="Your company" style={{ fontFamily: "Inter, sans-serif" }} />
                        <span className="help"><Tlt id="onboarding.nameHelp" /></span>
                    </div>

                    <div className="f">
                        <label className="lbl" htmlFor="dm"><Tlt id="onboarding.domain" /></label>
                        <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
                            <input
                                className={`in ${status === "ok" ? "good" : status === "bad" || status === "taken" || status === "empty" ? "bad" : ""}`}
                                id="dm"
                                value={domain}
                                onChange={(event) => {
                                    setDomain(event.target.value);
                                    setStatus("idle");
                                }}
                                onKeyDown={(event) => event.key === "Enter" && check()}
                                placeholder="agents.yourcompany.com"
                                aria-describedby="dm-help dm-res"
                                autoComplete="off"
                                spellCheck={false}
                                style={{ flex: "1 1 260px", minWidth: 0 }}
                            />
                            <button className="btn secondary" type="button" onClick={check} disabled={status === "checking"}>
                                <Tlt id={status === "checking" ? "onboarding.checking" : "onboarding.check"} />
                            </button>
                        </div>
                        <span id="dm-help" className="help">
                            <Tlt id="onboarding.domainHelp" /> <span className="mono" style={{ color: "var(--ink-muted)" }}>minh@{shownDomain || "yourdomain"}</span>.
                        </span>

                        <div id="dm-res" aria-live="polite">
                            {status === "ok" && result && (
                                <div className="res">
                                    <span className="y">✓</span> <Tlt id="onboarding.res.resolves" data={{ domain: result.domain }} />
                                    <br />
                                    <span className="y">✓</span> MX&nbsp;&nbsp;{result.mxPriority ?? 10} {result.mx[0]}
                                    <br />
                                    {result.imap && (
                                        <>
                                            <span className="y">✓</span> <Tlt id="onboarding.res.imap" data={{ host: result.imap }} />
                                            <br />
                                        </>
                                    )}
                                    <span className="c">i</span> <Tlt id={result.spf ? "onboarding.res.spf" : "onboarding.res.noSpf"} />
                                </div>
                            )}
                            {status === "bad" && (
                                <div className="res">
                                    <span className="r">✗</span> <Tlt id="onboarding.res.noMx" data={{ domain: shownDomain }} />
                                    <br />
                                    <span style={{ color: "var(--ink-muted)" }}><Tlt id="onboarding.res.noMxHelp" /></span>
                                </div>
                            )}
                            {status === "taken" && (
                                <div className="res">
                                    <span className="r">✗</span> <Tlt id="onboarding.res.taken" data={{ domain: shownDomain }} />
                                </div>
                            )}
                            {status === "empty" && (
                                <div className="res">
                                    <span className="r">✗</span> <Tlt id="onboarding.res.empty" />
                                </div>
                            )}
                        </div>
                    </div>

                    <div className="lock" role="note">
                        <span style={{ flex: "none", marginTop: 1 }}><Icon name="lock" size={18} /></span>
                        <span><Tlt id="onboarding.lock" /></span>
                    </div>

                    <label className="cbrow">
                        <input className="cb" type="checkbox" checked={confirmed} onChange={() => setConfirmed(!confirmed)} />
                        <span>
                            <Tlt id="onboarding.terms.before" />{" "}
                            <a href="/terms" target="_blank" rel="noreferrer"><Tlt id="onboarding.terms.tos" /></a>{" "}
                            <Tlt id="onboarding.terms.and" />{" "}
                            <a href="/privacy" target="_blank" rel="noreferrer"><Tlt id="onboarding.terms.privacy" /></a>.
                        </span>
                    </label>

                    <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 12, flexWrap: "wrap", paddingTop: 4, borderTop: "1px solid var(--line-100)" }}>
                        <span className="help" style={{ paddingTop: 16 }}>
                            <Tlt id={hint} />
                        </span>
                        <button className={`btn primary ${ready && !creating ? "" : "dis"}`} type="button" aria-disabled={!ready || creating} onClick={create} style={{ marginTop: 16 }}>
                            <Tlt id={creating ? "onboarding.creating" : "onboarding.continue"} />
                        </button>
                    </div>
                </section>
            </main>
        </div>
    );
}
