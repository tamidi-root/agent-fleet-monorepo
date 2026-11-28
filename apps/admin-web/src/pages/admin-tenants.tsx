import { getAPI } from "@clairejs/client";
import { getText, Tlt } from "@clairejs/react";
import { useNavigator } from "@clairejs/react-web";
import { useEffect, useState } from "react";

import { AdminApi, type AdminTenantRow, formatMonth, percentOf } from "common";

import { TenantStatusBadge, useGo } from "../components/admin-ui";

import "./admin-tenants.css";

export default function AdminTenantsPage() {
    const navigator = useNavigator();
    const go = useGo();
    const [tenants, setTenants] = useState<AdminTenantRow[]>();
    const [query, setQuery] = useState("");

    useEffect(() => {
        (async () => setTenants((await getAPI(AdminApi).listTenants())?.tenants || []))();
    }, []);

    const q = query.trim().toLowerCase();
    const list = (tenants || []).filter(
        (tenant) => !q || tenant.slug.includes(q) || tenant.name.toLowerCase().includes(q) || tenant.ownerEmail.toLowerCase().includes(q),
    );

    return (
        <div className="pg-admin-tenants af-page">
            <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
                <span className="lbl"><Tlt id="admin.label" /></span>
                <h1 className="mono" style={{ margin: 0, fontSize: 26, lineHeight: "32px", fontWeight: 500, letterSpacing: "-0.01em" }}><Tlt id="admin.tenants.title" /></h1>
            </div>

            <label style={{ display: "flex", alignItems: "center", gap: 8, height: 36, padding: "0 12px", background: "var(--bg-300)", border: "1px solid var(--line-200)", borderRadius: 4, maxWidth: 320 }}>
                <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="var(--ink-muted)" strokeWidth="1.5" aria-hidden="true"><circle cx="11" cy="11" r="7" /><path d="M20 20l-4-4" /></svg>
                <span style={{ position: "absolute", width: 1, height: 1, overflow: "hidden", clip: "rect(0 0 0 0)" }}><Tlt id="admin.tenants.searchLabel" /></span>
                <input
                    value={query}
                    onChange={(event) => setQuery(event.target.value)}
                    placeholder={getText(<Tlt id="admin.tenants.searchPlaceholder" />)}
                    style={{ flex: 1, minWidth: 0, background: "transparent", border: 0, outline: "none", color: "var(--ink)", font: '400 13px "JetBrains Mono", monospace' }}
                />
            </label>

            <section style={{ background: "var(--bg-100)", border: "1px solid var(--line-100)", borderRadius: 4, overflowX: "auto" }} aria-label="Tenant list">
                <table style={{ minWidth: 860 }}>
                    <thead>
                        <tr>
                            <th scope="col"><Tlt id="admin.tenants.col.tenant" /></th>
                            <th scope="col"><Tlt id="admin.tenants.col.owner" /></th>
                            <th scope="col" style={{ textAlign: "right" }}><Tlt id="admin.tenants.col.agents" /></th>
                            <th scope="col" style={{ textAlign: "right" }}><Tlt id="admin.tenants.col.computers" /></th>
                            <th scope="col"><Tlt id="admin.tenants.col.ready" /></th>
                            <th scope="col"><Tlt id="admin.tenants.col.status" /></th>
                        </tr>
                    </thead>
                    <tbody>
                        {list.map((tenant) => (
                            <tr key={tenant.id} className="link" onClick={() => navigator.navigate(`/tenants/${tenant.id}`)}>
                                <td>
                                    <a href={`/tenants/${tenant.id}`} onClick={go(`/tenants/${tenant.id}`)} style={{ display: "flex", flexDirection: "column", textDecoration: "none", color: "var(--ink)" }}>
                                        <span style={{ fontWeight: 600 }}>{tenant.slug}</span>
                                        <span className="meta"><Tlt id="admin.tenants.since" data={{ date: formatMonth(tenant.createdAt) }} /></span>
                                    </a>
                                </td>
                                <td className="mono" style={{ fontSize: 12 }}>{tenant.ownerEmail}</td>
                                <td className="num">{tenant.agents}</td>
                                <td className="num">{tenant.computers}</td>
                                <td>
                                    <div style={{ display: "flex", alignItems: "center", gap: 10 }}>
                                        <span className="mono" style={{ fontSize: 12, minWidth: 40 }}>{tenant.agentsReady} / {tenant.agents}</span>
                                        <div className="bar"><i style={{ width: `${percentOf(tenant.agentsReady, tenant.agents)}%` }} /></div>
                                    </div>
                                </td>
                                <td><TenantStatusBadge status={tenant.status} /></td>
                            </tr>
                        ))}
                    </tbody>
                </table>
                {tenants && !tenants.length && <p className="meta" style={{ margin: 16 }}><Tlt id="admin.tenants.empty" /></p>}
                {!!tenants?.length && !list.length && <p className="meta" style={{ margin: 16 }}><Tlt id="admin.tenants.noMatch" data={{ q: query.trim() }} /></p>}
            </section>
            <span className="meta"><Tlt id="admin.tenants.foot" /></span>
        </div>
    );
}
