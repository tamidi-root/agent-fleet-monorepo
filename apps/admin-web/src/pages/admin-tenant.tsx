import { getAPI } from "@clairejs/client";
import { getText, Tlt } from "@clairejs/react";
import { useNavigator } from "@clairejs/react-web";
import { useEffect, useState } from "react";
import { Fields } from "ui";

import { type AdminBillingPeriod, AdminApi, type AdminTenantDetail, AdminTenantStatus, BillState, formatCents, formatDate, percentOf } from "common";

import { BillStateBadge, ConfirmDialog, formatQuote, PanelEdit, RestrictedBadge, TenantStatusBadge, useGo, utcDay, utcMonth, utcMonthYear } from "../components/admin-ui";
import { notify } from "../helpers/notify";
import { Loading } from "../components/loading";

import "./admin-tenant.css";

const LIMITS = [
    { key: "maxAgents", fallback: "defaultMaxAgents", id: "l1" },
    { key: "maxComputers", fallback: "defaultMaxComputers", id: "l2" },
    { key: "requestsPerMinPerAgent", fallback: "defaultRequestsPerMinPerAgent", id: "l3" },
] as const;

type LimitKey = (typeof LIMITS)[number]["key"];

const quote = (period: AdminBillingPeriod) => formatQuote(period.totalQuote, period.currency);

const day = (timestamp: number) => `${utcDay(timestamp)} ${utcMonth(timestamp)}`;

export default function AdminTenantPage() {
    const navigator = useNavigator();
    const go = useGo();
    const id = navigator.getParams().id;
    const [tenant, setTenant] = useState<AdminTenantDetail>();
    const [editing, setEditing] = useState(false);
    const [draft, setDraft] = useState<Record<LimitKey, string>>({ maxAgents: "", maxComputers: "", requestsPerMinPerAgent: "" });
    const [confirming, setConfirming] = useState(false);
    const [paying, setPaying] = useState<AdminBillingPeriod>();
    //-- the request in flight, so only the button that sent it spins
    const [running, setRunning] = useState<"limits" | "suspend" | "pay">();

    useEffect(() => {
        (async () => setTenant(await getAPI(AdminApi).getTenant(id)))();
    }, [id]);

    if (!tenant) {
        return <div className="pg-admin-tenant af-page"><Loading page /></div>;
    }

    const suspended = tenant.status === AdminTenantStatus.SUSPENDED;
    const maxAgents = tenant.limits.maxAgents ?? tenant.limits.defaultMaxAgents;
    const maxComputers = tenant.limits.maxComputers ?? tenant.limits.defaultMaxComputers;

    const startEdit = () => {
        setDraft({
            maxAgents: tenant.limits.maxAgents?.toString() ?? "",
            maxComputers: tenant.limits.maxComputers?.toString() ?? "",
            requestsPerMinPerAgent: tenant.limits.requestsPerMinPerAgent?.toString() ?? "",
        });
        setEditing(true);
    };

    const saveLimits = async () => {
        if (running) return;
        const values: Partial<Record<LimitKey, number | null>> = {};
        for (const { key } of LIMITS) {
            const raw = draft[key].trim();
            const value = Number(raw);
            if (raw && (!Number.isInteger(value) || value < (key === "requestsPerMinPerAgent" ? 1 : 0))) {
                notify({ message: getText(<Tlt id="admin.tenant.limits.invalid" data={{ name: getText(<Tlt id={`admin.tenant.limits.${key}`} />) }} />), kind: "error" });
                return;
            }
            values[key] = raw ? value : null;
        }
        setRunning("limits");
        try {
            const updated = await getAPI(AdminApi).updateTenantLimits(tenant.id, values);
            if (updated) {
                setTenant(updated);
                setEditing(false);
            }
        } finally {
            setRunning(undefined);
        }
    };

    const toggleSuspended = async () => {
        if (running) return;
        setRunning("suspend");
        try {
            const updated = await getAPI(AdminApi).setTenantSuspended(tenant.id, { suspended: !suspended });
            if (updated) {
                setTenant(updated);
                notify({ message: getText(<Tlt id={suspended ? "admin.tenant.resumed" : "admin.tenant.suspendedToast"} data={{ name: tenant.name }} />), kind: "ok" });
            }
            setConfirming(false);
        } finally {
            setRunning(undefined);
        }
    };

    const markPaid = async () => {
        if (!paying?.billId || running) return;
        setRunning("pay");
        try {
            const updated = await getAPI(AdminApi).markBillPaid(tenant.id, paying.billId);
            if (updated) {
                setTenant(updated);
                notify({ message: getText(<Tlt id="admin.tenant.bill.paidToast" data={{ number: String(paying.number) }} />), kind: "ok" });
            }
            setPaying(undefined);
        } finally {
            setRunning(undefined);
        }
    };

    const overdue = tenant.billing.find((period) => period.state === BillState.OVERDUE);

    const usage = (count: number, max: number) => (
        <span style={{ display: "flex", gap: 10, alignItems: "center" }}>
            <span className="val">{count} / {max}</span>
            <span className="bar" style={{ width: 72 }}><i style={{ width: `${percentOf(count, max)}%` }} /></span>
        </span>
    );

    return (
        <div className="pg-admin-tenant af-page">
            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "flex-end", gap: 16, flexWrap: "wrap" }}>
                <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
                    <span className="lbl">
                        <a href="/tenants" onClick={go("/tenants")} style={{ color: "var(--ink-muted)", textDecoration: "none" }}><Tlt id="admin.tenants.title" /></a> / {tenant.name}
                    </span>
                    <div style={{ display: "flex", gap: 12, alignItems: "center", flexWrap: "wrap" }}>
                        <h1 className="mono" style={{ margin: 0, fontSize: 26, lineHeight: "32px", fontWeight: 500, letterSpacing: "-0.01em" }}>{tenant.name}</h1>
                        <TenantStatusBadge status={tenant.status} />
                        {tenant.restrictedAt && <RestrictedBadge />}
                    </div>
                </div>
                <button className={`btn ${suspended ? "secondary" : "danger"}`} type="button" onClick={() => setConfirming(true)}>
                    <Tlt id={suspended ? "admin.tenant.resume" : "admin.tenant.suspend"} />
                </button>
            </div>

            <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(min(340px, 100%), 1fr))", gap: 20, alignItems: "stretch" }}>
                <section className="panel" aria-labelledby="tp-h">
                    <div className="ph"><h2 id="tp-h" className="lbl" style={{ margin: 0 }}><Tlt id="admin.tenant.profile" /></h2></div>
                    <div className="kv"><span><Tlt id="admin.tenant.companyId" /></span><span className="val">{tenant.id}</span></div>
                    <div className="kv"><span><Tlt id="admin.tenant.companyName" /></span><span>{tenant.name}</span></div>
                    <div className="kv"><span><Tlt id="admin.tenant.owner" /></span><span className="val">{tenant.ownerEmail}</span></div>
                    <div className="kv"><span><Tlt id="admin.tenant.joined" /></span><span className="val">{formatDate(tenant.createdAt)}</span></div>
                    {tenant.restrictedAt && (
                        <div className="kv">
                            <span><Tlt id="admin.tenant.restricted" /></span>
                            <span className="val" style={{ color: "var(--danger)" }}>
                                <Tlt id={overdue ? "admin.tenant.restrictedSinceBill" : "admin.tenant.restrictedSince"} data={{ date: formatDate(tenant.restrictedAt), number: String(overdue?.number ?? "") }} />
                            </span>
                        </div>
                    )}
                </section>

                <section className="panel" aria-labelledby="tu-h">
                    <div className="ph"><h2 id="tu-h" className="lbl" style={{ margin: 0 }}><Tlt id="admin.tenant.usage" /></h2></div>
                    <div className="kv"><span><Tlt id="admin.tenant.agents" /></span>{usage(tenant.agents, maxAgents)}</div>
                    <div className="kv"><span><Tlt id="admin.tenant.computers" /></span>{usage(tenant.computers, maxComputers)}</div>
                    <div className="kv"><span><Tlt id="admin.tenant.projects" /></span><span className="val">{tenant.projects}</span></div>
                    <div className="kv"><span><Tlt id="admin.tenant.rateHits" /></span><span className="val" style={{ color: "var(--ink-faint)" }}>—</span></div>
                </section>

                <section className="panel" aria-labelledby="tl-h">
                    <div className="ph">
                        <h2 id="tl-h" className="lbl" style={{ margin: 0 }}><Tlt id="admin.tenant.limits" /></h2>
                        <PanelEdit editing={editing} busy={running === "limits"} disabled={!!running} onEdit={startEdit} onCancel={() => setEditing(false)} onSave={saveLimits} />
                    </div>
                    <Fields busy={running === "limits"}>
                    {LIMITS.map(({ key, fallback, id: inputId }) => {
                        const override = tenant.limits[key];
                        return (
                            <div key={key} className="kv">
                                <label htmlFor={inputId}><Tlt id={`admin.tenant.limits.${key}`} /></label>
                                {!editing ? (
                                    <span style={{ display: "flex", gap: 8, alignItems: "center" }}>
                                        <span className="val">{override ?? tenant.limits[fallback]}</span>
                                        <span className="meta"><Tlt id={override === undefined ? "admin.tenant.limits.default" : "admin.tenant.limits.override"} /></span>
                                    </span>
                                ) : (
                                    <input
                                        className="in"
                                        id={inputId}
                                        inputMode="numeric"
                                        value={draft[key]}
                                        placeholder={String(tenant.limits[fallback])}
                                        onChange={(event) => setDraft({ ...draft, [key]: event.target.value })}
                                        onKeyDown={(event) => event.key === "Enter" && saveLimits()}
                                    />
                                )}
                            </div>
                        );
                    })}
                    </Fields>
                    <span className="meta"><Tlt id="admin.tenant.limits.foot" /></span>
                </section>
            </div>

            <section className="panel" aria-labelledby="tb-h">
                <div className="ph"><h2 id="tb-h" className="lbl" style={{ margin: 0 }}><Tlt id="admin.tenant.billing" /></h2></div>
                <div style={{ overflowX: "auto" }}>
                    <table style={{ minWidth: 820 }}>
                        <thead>
                            <tr>
                                <th scope="col"><Tlt id="admin.tenant.billing.period" /></th>
                                <th scope="col" style={{ textAlign: "right" }}><Tlt id="admin.tenant.billing.members" /></th>
                                <th scope="col" style={{ textAlign: "right" }}><Tlt id="admin.tenant.billing.computers" /></th>
                                <th scope="col" style={{ textAlign: "right" }}><Tlt id="admin.tenant.billing.amount" /></th>
                                <th scope="col"><Tlt id="admin.tenant.billing.status" /></th>
                                <th scope="col"><Tlt id="admin.tenant.billing.issued" /></th>
                                <th scope="col"><span style={{ position: "absolute", width: 1, height: 1, overflow: "hidden", clip: "rect(0 0 0 0)" }}><Tlt id="admin.tenant.billing.invoice" /></span></th>
                            </tr>
                        </thead>
                        <tbody>
                            {tenant.billing.map((period) => {
                                const state = period.state ?? BillState.IN_PROGRESS;
                                const unpaid = state === BillState.DUE || state === BillState.OVERDUE;
                                return (
                                <tr key={period.start}>
                                    <td>
                                        <div style={{ display: "flex", flexDirection: "column" }}>
                                            <span className="mono" style={{ fontSize: 13, color: "var(--ink)" }}>
                                                {utcMonthYear(period.end)}
                                                {period.billId && <span className="meta"> · <a href={`/billing/${period.billId}`} onClick={go(`/billing/${period.billId}`)}>#{period.number}</a></span>}
                                            </span>
                                            <span className="meta">
                                                {utcDay(period.start)} – {utcDay(period.end)} {utcMonth(period.end)}
                                                {period.fromCreateDate && <> · <Tlt id="admin.tenant.billing.fromCreate" /></>}
                                            </span>
                                        </div>
                                    </td>
                                    <td className="num">
                                        <Tlt id="admin.tenant.billing.days" data={{ count: String(period.members), days: String(period.memberDays) }} />
                                        <div className="meta">{formatCents(period.memberCents)}</div>
                                    </td>
                                    <td className="num">
                                        <Tlt id="admin.tenant.billing.days" data={{ count: String(period.computers), days: String(period.computerDays) }} />
                                        <div className="meta">{formatCents(period.computerCents)}</div>
                                    </td>
                                    <td className="num" style={{ color: "var(--ink)", fontSize: 13 }}>
                                        {formatCents(period.totalCents)}
                                        {!period.inProgress && (
                                            <div className="meta">
                                                <Tlt id="admin.tenant.billing.extras" data={{ storage: formatCents(period.storageCents), vat: formatCents(period.vatCents) }} />
                                            </div>
                                        )}
                                        {!!period.totalQuote && <div className="meta">{quote(period)}</div>}
                                    </td>
                                    <td><BillStateBadge state={state} /></td>
                                    <td className="meta">
                                        {period.inProgress ? (
                                            <Tlt id="admin.tenant.billing.issues" data={{ date: day(period.issuesAt) }} />
                                        ) : (
                                            <div style={{ display: "flex", flexDirection: "column" }}>
                                                <span>{day(period.issuesAt)}</span>
                                                {period.paidAt ? (
                                                    <Tlt id="admin.tenant.billing.paidOn" data={{ date: day(period.paidAt) }} />
                                                ) : (
                                                    period.dueAt && <Tlt id="admin.tenant.billing.dueOn" data={{ date: day(period.dueAt) }} />
                                                )}
                                            </div>
                                        )}
                                    </td>
                                    <td style={{ textAlign: "right" }}>
                                        {unpaid ? (
                                            <button className="btn secondary" type="button" onClick={() => setPaying(period)}>
                                                <Tlt id="admin.tenant.bill.markPaid" />
                                            </button>
                                        ) : (
                                            <span className="meta">—</span>
                                        )}
                                    </td>
                                </tr>
                                );
                            })}
                        </tbody>
                    </table>
                </div>
                <span className="meta">
                    <Tlt id="admin.tenant.billing.foot" data={{ member: formatCents(tenant.pricePerMemberCents), computer: formatCents(tenant.pricePerComputerCents) }} />
                </span>
            </section>

            {paying && (
                <ConfirmDialog
                    label={<Tlt id="admin.tenant.confirmLabel" />}
                    title={<Tlt id="admin.tenant.bill.markPaidTitle" data={{ number: String(paying.number), amount: quote(paying) || formatCents(paying.totalCents) }} />}
                    body={<Tlt id="admin.tenant.bill.markPaidBody" />}
                    confirm={<Tlt id="admin.tenant.bill.markPaid" />}
                    busy={running === "pay"}
                    onConfirm={markPaid}
                    onClose={() => setPaying(undefined)}
                />
            )}

            {confirming && (
                <ConfirmDialog
                    label={<Tlt id="admin.tenant.confirmLabel" />}
                    title={<Tlt id={suspended ? "admin.tenant.resumeTitle" : "admin.tenant.suspendTitle"} data={{ name: tenant.name }} />}
                    body={<Tlt id={suspended ? "admin.tenant.resumeBody" : "admin.tenant.suspendBody"} />}
                    confirm={<Tlt id={suspended ? "admin.tenant.resume" : "admin.tenant.suspend"} />}
                    danger={!suspended}
                    busy={running === "suspend"}
                    onConfirm={toggleSuspended}
                    onClose={() => setConfirming(false)}
                />
            )}
        </div>
    );
}
