import { getAPI } from "@clairejs/client";
import { Tlt } from "@clairejs/react";
import { useEffect, useState } from "react";

import { AdminApi, AdminAttentionReason, type AdminOverview, AdminTenantStatus, formatCents, formatDate } from "common";

import { TenantStatusBadge, useGo, utcMonth } from "../components/admin-ui";

import "./system-admin.css";

//-- only the control plane can be measured today (this request); the other services don't report yet
const NOT_REPORTING = ["ingress", "relay"] as const;

const ATTENTION_STATUS: Record<AdminAttentionReason, AdminTenantStatus> = {
    [AdminAttentionReason.NO_COMPUTER]: AdminTenantStatus.ONBOARDING,
    [AdminAttentionReason.NO_AGENTS]: AdminTenantStatus.ONBOARDING,
    [AdminAttentionReason.SUSPENDED]: AdminTenantStatus.SUSPENDED,
};

export default function SystemAdminPage() {
    const go = useGo();
    const [data, setData] = useState<AdminOverview>();
    const [latency, setLatency] = useState<number>();

    useEffect(() => {
        (async () => {
            const started = performance.now();
            const overview = await getAPI(AdminApi).getOverview();
            setLatency(Math.round(performance.now() - started));
            setData(overview);
        })();
    }, []);

    const big = { fontSize: 22, lineHeight: "28px" };

    return (
        <div className="pg-system-admin af-page">
            <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
                <span className="lbl"><Tlt id="admin.overview.label" /></span>
                <h1 className="mono" style={{ margin: 0, fontSize: 26, lineHeight: "32px", fontWeight: 500, letterSpacing: "-0.01em" }}><Tlt id="admin.overview.title" /></h1>
                <p style={{ margin: 0, color: "var(--ink-muted)", maxWidth: 680 }}><Tlt id="admin.overview.body" /></p>
            </div>

            <span className="lbl" style={{ marginBottom: -12 }}><Tlt id="admin.overview.health" /></span>
            <section aria-label="System health" style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(200px, 1fr))", gap: 12 }}>
                <div className="tile">
                    <span className="lbl"><Tlt id="admin.overview.controlPlane" /></span>
                    {data ? (
                        <span className="b ok" style={{ alignSelf: "flex-start" }}><span className="d" /><Tlt id="admin.overview.ok" /></span>
                    ) : (
                        <span className="b idle" style={{ alignSelf: "flex-start" }}><span className="d" /><Tlt id="admin.overview.checking" /></span>
                    )}
                    <span className="meta">{latency !== undefined ? <Tlt id="admin.overview.answered" data={{ ms: String(latency) }} /> : "—"}</span>
                </div>
                {NOT_REPORTING.map((key) => (
                    <div key={key} className="tile">
                        <span className="lbl"><Tlt id={`admin.overview.${key}`} /></span>
                        <span className="b idle" style={{ alignSelf: "flex-start" }}><span className="d" /><Tlt id="admin.overview.notReporting" /></span>
                        <span className="meta"><Tlt id="admin.overview.notTracked" /></span>
                    </div>
                ))}
                <div className="tile">
                    <span className="lbl"><Tlt id="admin.overview.inbox" /></span>
                    <span className="mono" style={big}>—</span>
                    <span className="meta"><Tlt id="admin.overview.notTracked" /></span>
                </div>
                <div className="tile">
                    <span className="lbl"><Tlt id="admin.overview.sweeper" /></span>
                    <span className="b idle" style={{ alignSelf: "flex-start" }}><span className="d" /><Tlt id="admin.overview.notReporting" /></span>
                    <span className="meta"><Tlt id="admin.overview.notTracked" /></span>
                </div>
            </section>

            {data && (
                <>
                    <span className="lbl" style={{ marginBottom: -12 }}><Tlt id="admin.overview.summary" /></span>
                    <section aria-label="Summary" style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(200px, 1fr))", gap: 12 }}>
                        <div className="tile">
                            <span className="lbl"><Tlt id="admin.overview.tenants" /></span>
                            <span className="mono" style={big}>{data.tenants}</span>
                            <span className="meta">
                                <Tlt id="admin.overview.tenantsMeta" data={{ active: String(data.tenantsActive), onboarding: String(data.tenantsOnboarding), suspended: String(data.tenantsSuspended) }} />
                            </span>
                        </div>
                        <div className="tile">
                            <span className="lbl"><Tlt id="admin.overview.agents" /></span>
                            <span className="mono" style={big}>{data.agents}</span>
                            <span className="meta"><Tlt id="admin.overview.agentsMeta" data={{ count: String(data.agentsReady) }} /></span>
                        </div>
                        <div className="tile">
                            <span className="lbl"><Tlt id="admin.overview.computers" /></span>
                            <span className="mono" style={big}>{data.computers}</span>
                            <span className="meta"><Tlt id="admin.overview.computersMeta" data={{ online: String(data.computersOnline), offline: String(data.computersOffline) }} /></span>
                        </div>
                        <div className="tile">
                            <span className="lbl"><Tlt id="admin.overview.billing" data={{ month: utcMonth(data.month) }} /></span>
                            <span className="mono" style={big}>{formatCents(data.billingCents)}</span>
                            <span className="meta"><Tlt id="admin.overview.billingMeta" data={{ count: String(data.billingTenants) }} /></span>
                        </div>
                    </section>

                    <div style={{ display: "flex", flexWrap: "wrap", gap: 24, alignItems: "stretch" }}>
                        <section className="panel" aria-labelledby="att-h" style={{ flex: "1 1 420px", minWidth: 0 }}>
                            <div className="ph">
                                <h2 id="att-h" className="lbl" style={{ margin: 0 }}><Tlt id="admin.overview.attention" /></h2>
                                <a className="btn ghost" href="/tenants" onClick={go("/tenants")} style={{ height: 28, padding: "0 8px", fontSize: 12 }}><Tlt id="admin.overview.allTenants" /></a>
                            </div>
                            {data.attention.map((item) => (
                                <a key={item.id} className="kv" href={`/tenants/${item.id}`} onClick={go(`/tenants/${item.id}`)} style={{ textDecoration: "none", color: "inherit" }}>
                                    <span style={{ display: "flex", flexDirection: "column" }}>
                                        <span style={{ color: "var(--ink)", fontWeight: 600 }}>{item.name}</span>
                                        <span className="meta">
                                            {item.reason === AdminAttentionReason.NO_COMPUTER && <Tlt id={item.count === 1 ? "admin.overview.needComputer.one" : "admin.overview.needComputer"} data={{ count: String(item.count) }} />}
                                            {item.reason === AdminAttentionReason.NO_AGENTS && <Tlt id="admin.overview.noAgents" data={{ date: formatDate(item.createdAt) }} />}
                                            {item.reason === AdminAttentionReason.SUSPENDED && <Tlt id="admin.overview.suspended" />}
                                        </span>
                                    </span>
                                    <TenantStatusBadge status={ATTENTION_STATUS[item.reason]} />
                                </a>
                            ))}
                            {!data.attention.length && <p className="meta" style={{ margin: 0 }}><Tlt id="admin.overview.attentionEmpty" /></p>}
                        </section>
                        <section className="panel" aria-labelledby="new-h" style={{ flex: "1 1 320px", minWidth: 0 }}>
                            <div className="ph"><h2 id="new-h" className="lbl" style={{ margin: 0 }}><Tlt id="admin.overview.thisMonth" /></h2></div>
                            <div className="kv"><span><Tlt id="admin.overview.newTenants" /></span><span className="val">{data.newTenants}</span></div>
                            <div className="kv"><span><Tlt id="admin.overview.agentsHired" /></span><span className="val">{data.agentsHired}</span></div>
                            <div className="kv"><span><Tlt id="admin.overview.prsMerged" /></span><span className="val" style={{ color: "var(--ink-faint)" }}>—</span></div>
                            <div className="kv"><span><Tlt id="admin.overview.relayMessages" /></span><span className="val" style={{ color: "var(--ink-faint)" }}>—</span></div>
                        </section>
                    </div>
                </>
            )}
        </div>
    );
}
