import { getAPI } from "@clairejs/client";
import { getText, Tlt } from "@clairejs/react";
import { useNavigator } from "@clairejs/react-web";
import { useEffect, useState } from "react";

import { ADMIN_BILLS_PER_PAGE, AdminApi, type AdminBillList, type AdminTenantRow, formatCents } from "common";

import { BillStateBadge, formatQuote, useGo, utcDay, utcMonth, utcMonthYear } from "../components/admin-ui";

import "./admin-bills.css";

const day = (timestamp: number) => `${utcDay(timestamp)} ${utcMonth(timestamp)}`;

//-- Issued bills across companies, newest period first; ?tenant=<id> for one company.
export default function AdminBillsPage() {
    const navigator = useNavigator();
    const go = useGo();
    const queries = navigator.getQueries();
    const tenantId = typeof queries.tenant === "string" ? queries.tenant : "";
    const page = Math.max(1, Number(queries.page) || 1);
    const [list, setList] = useState<AdminBillList>();
    const [tenants, setTenants] = useState<AdminTenantRow[]>([]);

    useEffect(() => {
        (async () => setTenants((await getAPI(AdminApi).listTenants())?.tenants || []))();
    }, []);

    useEffect(() => {
        setList(undefined);
        (async () => setList(await getAPI(AdminApi).listBills(page, tenantId || undefined)))();
    }, [tenantId, page]);

    const open = (next: { tenant?: string; page?: number }) => {
        const params = new URLSearchParams();
        if (next.tenant) params.set("tenant", next.tenant);
        if (next.page && next.page > 1) params.set("page", String(next.page));
        const query = params.toString();
        navigator.navigate(query ? `/billing?${query}` : "/billing", { replace: true });
    };

    const pages = list ? Math.max(1, Math.ceil(list.total / ADMIN_BILLS_PER_PAGE)) : 1;

    return (
        <div className="pg-admin-bills af-page">
            <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
                <span className="lbl"><Tlt id="admin.label" /></span>
                <h1 className="mono" style={{ margin: 0, fontSize: 26, lineHeight: "32px", fontWeight: 500, letterSpacing: "-0.01em" }}><Tlt id="admin.bills.title" /></h1>
            </div>

            <label style={{ display: "flex", alignItems: "center", gap: 10 }}>
                <span className="lbl"><Tlt id="admin.bills.tenant" /></span>
                <select className="in w" value={tenantId} onChange={(event) => open({ tenant: event.target.value })}>
                    <option value="">{getText(<Tlt id="admin.bills.allTenants" />)}</option>
                    {tenants.map((tenant) => (
                        <option key={tenant.id} value={tenant.id}>{tenant.name}</option>
                    ))}
                </select>
            </label>

            <section style={{ background: "var(--bg-100)", border: "1px solid var(--line-100)", borderRadius: 4, overflowX: "auto" }} aria-label={getText(<Tlt id="admin.bills.title" />)}>
                <table style={{ minWidth: 820 }}>
                    <thead>
                        <tr>
                            <th scope="col"><Tlt id="admin.bills.col.tenant" /></th>
                            <th scope="col"><Tlt id="admin.bills.col.period" /></th>
                            <th scope="col" style={{ textAlign: "right" }}><Tlt id="admin.bills.col.amount" /></th>
                            <th scope="col"><Tlt id="admin.bills.col.status" /></th>
                            <th scope="col"><Tlt id="admin.bills.col.dates" /></th>
                        </tr>
                    </thead>
                    <tbody>
                        {list?.bills.map((bill) => (
                            <tr key={bill.id} className="link" onClick={() => navigator.navigate(`/billing/${bill.id}`)}>
                                <td>
                                    <a href={`/billing/${bill.id}`} onClick={go(`/billing/${bill.id}`)} style={{ display: "flex", flexDirection: "column", textDecoration: "none", color: "var(--ink)" }}>
                                        <span style={{ fontWeight: 600 }}>{bill.tenantName || bill.tenantId}</span>
                                        <span className="meta">#{bill.number}</span>
                                    </a>
                                </td>
                                <td>
                                    <span className="mono" style={{ fontSize: 13 }}>{utcMonthYear(bill.periodEnd)}</span>
                                    <div className="meta">{utcDay(bill.periodStart)} – {day(bill.periodEnd)}</div>
                                </td>
                                <td className="num" style={{ color: "var(--ink)", fontSize: 13 }}>
                                    {formatCents(bill.totalCents)}
                                    <div className="meta">{formatQuote(bill.totalQuote, bill.currency)}</div>
                                </td>
                                <td><BillStateBadge state={bill.state} /></td>
                                <td className="meta">
                                    <Tlt id={bill.paidAt ? "admin.tenant.billing.paidOn" : "admin.tenant.billing.dueOn"} data={{ date: day(bill.paidAt || bill.dueAt) }} />
                                </td>
                            </tr>
                        ))}
                    </tbody>
                </table>
                {list && !list.bills.length && <p className="meta" style={{ margin: 16 }}><Tlt id="admin.bills.empty" /></p>}
            </section>

            {pages > 1 && (
                <div style={{ display: "flex", alignItems: "center", gap: 12 }}>
                    <button className="btn secondary" type="button" disabled={page <= 1} onClick={() => open({ tenant: tenantId, page: page - 1 })}>
                        <Tlt id="admin.bills.newer" />
                    </button>
                    <span className="meta"><Tlt id="admin.bills.page" data={{ page: String(page), pages: String(pages) }} /></span>
                    <button className="btn secondary" type="button" disabled={page >= pages} onClick={() => open({ tenant: tenantId, page: page + 1 })}>
                        <Tlt id="admin.bills.older" />
                    </button>
                </div>
            )}
        </div>
    );
}
