import { getAPI } from "@clairejs/client";
import { getText, Tlt, useLanguage } from "@clairejs/react";
import { useNavigator } from "@clairejs/react-web";
import { useState } from "react";
import { Icon } from "ui";

import { BillingApi, formatCents, formatDate, formatMonth, percentOf, RealtimeEventType, TenantApi } from "common";

import { BuyManaDialog } from "../components/buy-mana-dialog";
import { useReloadCompany } from "../components/console-shell";
import { notify } from "../helpers/notify";
import { useRealtime } from "../helpers/realtime";
import { useDispatch, useStore } from "../store";

import "./company.css";

const SETUP = ["aiProviders", "memory"] as const;
const SETTINGS_SECTION = { aiProviders: "ai", memory: "memory" } as const;

export default function CompanyPage() {
    const navigator = useNavigator();
    const company = useStore((store) => store.company)!;
    const dispatchCompany = useDispatch((store) => store.company);
    const reloadCompany = useReloadCompany();
    const [editing, setEditing] = useState(false);
    const [draft, setDraft] = useState(company.name);
    const [saving, setSaving] = useState(false);
    const [checking, setChecking] = useState(false);
    const [buying, setBuying] = useState(false);
    const [refreshing, setRefreshing] = useState(false);
    const [language] = useLanguage();
    const refreshLabel = getText(<Tlt id="company.tiles.manaRefresh" />, language);
    //-- a purchase paid, or usage read from LiteLLM
    useRealtime([RealtimeEventType.MANA], () => void reloadCompany());

    const go = (path: string) => (event: React.MouseEvent) => {
        event.preventDefault();
        navigator.navigate(path);
    };

    const startEditing = () => {
        setDraft(company.name);
        setEditing(true);
    };

    const save = async () => {
        const name = draft.trim();
        if (saving) return;
        if (!name || name === company.name) {
            setEditing(false);
            return;
        }
        setSaving(true);
        try {
            const updated = await getAPI(TenantApi).updateTenant({ name });
            if (updated) {
                await dispatchCompany(updated);
            }
            setEditing(false);
        } finally {
            setSaving(false);
        }
    };

    const checkEmail = async () => {
        setChecking(true);
        try {
            const result = await getAPI(TenantApi).checkDomain({ domain: company.emailDomain });
            notify(
                result?.mx.length
                    ? { message: `${company.emailDomain} · MX ${result.mx[0]}`, kind: "ok" }
                    : { message: `No MX records for ${company.emailDomain}`, kind: "error" },
            );
            await reloadCompany();
        } finally {
            setChecking(false);
        }
    };

    const refreshMana = async () => {
        setRefreshing(true);
        try {
            await getAPI(BillingApi).refreshMana();
            await reloadCompany();
        } finally {
            setRefreshing(false);
        }
    };

    const done = 1 + SETUP.filter((key) => company.setup[key]).length;

    return (
        <div className="pg-company af-page">
            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "flex-end", gap: 16, flexWrap: "wrap" }}>
                <div style={{ display: "flex", gap: 16, alignItems: "center" }}>
                    <span style={{ width: 56, height: 56, borderRadius: 4, background: "var(--signal-tint)", border: "1px solid var(--signal-text)", color: "var(--signal-text)", display: "flex", alignItems: "center", justifyContent: "center", font: '500 22px "JetBrains Mono", monospace' }}>
                        {company.name.charAt(0).toUpperCase()}
                    </span>
                    <div style={{ display: "flex", flexDirection: "column", gap: 4 }}>
                        <span className="lbl"><Tlt id="company.label" /></span>
                        <h1 className="mono" style={{ margin: 0, fontSize: 26, lineHeight: "32px", fontWeight: 500, letterSpacing: "-0.01em" }}>{company.name}</h1>
                    </div>
                </div>
                <div style={{ display: "flex", gap: 8 }}>
                    <a className="btn secondary" href="/company/settings" onClick={go("/company/settings")}><Tlt id="company.settings" /></a>
                    <a className="btn primary" href="/team/hire" onClick={go("/team/hire")}><Tlt id="company.hire" /></a>
                </div>
            </div>

            <section aria-label="At a glance" style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(180px, 1fr))", gap: 12 }}>
                <a className="tile" href="/team" onClick={go("/team")}>
                    <span className="lbl"><Tlt id="company.tiles.agents" /></span>
                    <span className="num">{company.agents}</span>
                    <span className="meta"><Tlt id="company.tiles.agentsReady" data={{ count: String(company.agentsReady) }} /></span>
                    <div className="bar"><i style={{ width: `${percentOf(company.agentsReady, company.agents)}%` }} /></div>
                </a>
                <a className="tile" href="/team" onClick={go("/team")}>
                    <span className="lbl"><Tlt id="company.tiles.working" /></span>
                    <span className="num" style={{ color: "var(--signal-text)" }}>{company.working}</span>
                    <span className="meta"><Tlt id="company.tiles.workingMeta" data={{ sleeping: String(company.sleeping), noComputer: String(company.noComputer) }} /></span>
                </a>
                <a className="tile" href="/projects" onClick={go("/projects")}>
                    <span className="lbl"><Tlt id="company.tiles.projects" /></span>
                    <span className="num">{company.projects}</span>
                    <span className="meta"><Tlt id="company.tiles.projectsMeta" data={{ count: String(company.attention) }} /></span>
                </a>
                <a className="tile" href="/company/settings?sec=ai" onClick={go("/company/settings?sec=ai")}>
                    <span className="lbl"><Tlt id="company.tiles.spend" data={{ month: formatMonth(Date.now()).split(" ")[0] }} /></span>
                    <span className="num">{formatCents(company.spendCents)}</span>
                    <span className="meta"><Tlt id="company.tiles.spendMeta" data={{ cap: formatCents(company.capCents) }} /></span>
                    <div className="bar"><i style={{ width: `${percentOf(company.spendCents, company.capCents)}%` }} /></div>
                </a>
                {company.manaLeft !== undefined && (
                    <div className="tile">
                        <span className="tile-head">
                            <span className="lbl"><Tlt id="company.tiles.mana" /></span>
                            <button className="tile-refresh" type="button" onClick={refreshMana} disabled={refreshing} aria-busy={refreshing} aria-label={refreshLabel} title={refreshLabel}>
                                <Icon name="refresh" size={14} />
                            </button>
                        </span>
                        <span className="num">{Math.max(0, company.manaLeft).toLocaleString("en-US")}</span>
                        <span className="meta">
                            <Tlt id={company.manaLeft > 0 ? "company.tiles.manaMeta" : "company.tiles.manaEmpty"} data={{ usd: (Math.max(0, company.manaLeft) / 1000).toFixed(2) }} />
                            {" · "}
                            <button className="link" type="button" aria-haspopup="dialog" onClick={() => setBuying(true)}><Tlt id="company.tiles.buyMana" /></button>
                        </span>
                        <div className="bar"><i className={company.manaLeft < (company.manaBought || 0) * 0.1 ? "hot" : ""} style={{ width: `${percentOf(Math.max(0, company.manaLeft), company.manaBought || 0)}%` }} /></div>
                    </div>
                )}
            </section>
            {buying && <BuyManaDialog onClose={() => setBuying(false)} onPaid={() => void reloadCompany()} />}

            <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(360px, 1fr))", gap: 20, alignItems: "stretch" }}>
                <section className="card" aria-labelledby="p-h">
                    <div className="ch">
                        <h2 id="p-h" className="lbl" style={{ margin: 0 }}><Tlt id="company.profile.title" /></h2>
                        {editing ? (
                            <span style={{ display: "flex", gap: 8 }}>
                                <button className="btn ghost sm" type="button" onClick={() => setEditing(false)} disabled={saving}><Tlt id="company.cancel" /></button>
                                <button className="btn primary sm" type="button" onClick={save} disabled={saving}><Tlt id="company.save" /></button>
                            </span>
                        ) : (
                            <button className="btn ghost sm" type="button" onClick={startEditing}>
                                <Icon name="edit" size={14} />
                                <Tlt id="company.edit" />
                            </button>
                        )}
                    </div>
                    <div className="kv"><span><Tlt id="company.profile.id" /></span><span className="mono" style={{ fontSize: 12 }}>{company.id}</span></div>
                    <div className="kv">
                        <label htmlFor="cn"><Tlt id="company.profile.name" /></label>
                        {editing ? (
                            <input
                                className="in edit"
                                id="cn"
                                value={draft}
                                autoFocus
                                maxLength={128}
                                onChange={(event) => setDraft(event.target.value)}
                                onKeyDown={(event) => {
                                    if (event.key === "Enter") save();
                                    if (event.key === "Escape") setEditing(false);
                                }}
                            />
                        ) : (
                            <span>{company.name}</span>
                        )}
                    </div>
                    <div className="kv">
                        <span><Tlt id="company.profile.domain" /></span>
                        <span style={{ display: "flex", gap: 8, alignItems: "center" }}>
                            <span className="mono" style={{ fontSize: 12 }}>{company.emailDomain}</span>
                            <span role="img" aria-label="read-only" style={{ color: "var(--ink-muted)", display: "flex" }}><Icon name="lock" size={12} strokeWidth={2} /></span>
                        </span>
                    </div>
                    <div className="kv"><span><Tlt id="company.profile.owner" /></span><span className="mono" style={{ fontSize: 12 }}>{company.ownerEmail}</span></div>
                    <div className="kv"><span><Tlt id="company.profile.joined" /></span><span className="mono" style={{ fontSize: 12 }}>{formatDate(company.createdAt)}</span></div>
                </section>

                <section className="card" aria-labelledby="s-h">
                    <div className="ch">
                        <h2 id="s-h" className="lbl" style={{ margin: 0 }}><Tlt id="company.setup.title" data={{ done: String(done), total: String(SETUP.length + 1) }} /></h2>
                        <a className="mono" href="/company/settings" onClick={go("/company/settings")} style={{ fontSize: 12 }}><Tlt id="company.settings" /></a>
                    </div>
                    <div className="chk done">
                        <span className="box"><svg width="10" height="10" viewBox="0 0 24 24" fill="none" stroke="var(--on-signal)" strokeWidth="3" aria-hidden="true"><path d="M4 12l5 5L20 6" /></svg></span>
                        <span style={{ flex: 1, display: "flex", flexDirection: "column" }}>
                            <span className="t" style={{ color: "var(--ink)" }}><Tlt id="company.setup.email" /></span>
                            <span className="meta">{company.emailDomain} · MX ok</span>
                        </span>
                        <button className="btn ghost sm" type="button" onClick={checkEmail} disabled={checking}><Tlt id="company.setup.check" /></button>
                    </div>
                    {SETUP.map((key) => (
                        <div key={key} className={`chk ${company.setup[key] ? "done" : ""}`}>
                            <span className="box">
                                {company.setup[key] && <svg width="10" height="10" viewBox="0 0 24 24" fill="none" stroke="var(--on-signal)" strokeWidth="3" aria-hidden="true"><path d="M4 12l5 5L20 6" /></svg>}
                            </span>
                            <span style={{ flex: 1, display: "flex", flexDirection: "column" }}>
                                <span className="t"><Tlt id={`company.setup.${key}`} /></span>
                                <span className="meta"><Tlt id={`company.setup.${key}Meta`} /></span>
                            </span>
                            <a className="btn secondary sm" href={`/company/settings?sec=${SETTINGS_SECTION[key]}`} onClick={go(`/company/settings?sec=${SETTINGS_SECTION[key]}`)}>
                                <Tlt id={company.setup[key] ? "company.setup.view" : "company.setup.setUp"} />
                            </a>
                        </div>
                    ))}
                </section>
            </div>
        </div>
    );
}
