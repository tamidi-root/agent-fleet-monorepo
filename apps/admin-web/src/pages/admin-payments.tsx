import { getAPI } from "@clairejs/client";
import { getText, Tlt } from "@clairejs/react";
import { useNavigator } from "@clairejs/react-web";
import { useEffect, useState } from "react";

import { ADMIN_PAYMENTS_PER_PAGE, AdminApi, type AdminPaymentList, type AdminPaymentRow, AdminPaymentStatus, AdminPaymentType } from "common";

import { ConfirmDialog, formatQuote, useGo, utcDay, utcMonth } from "../components/admin-ui";
import { notify } from "../helpers/notify";

import "./admin-bills.css";

const time = (timestamp: number) => `${utcDay(timestamp)} ${utcMonth(timestamp)} ${new Date(timestamp).getUTCFullYear()} ${new Date(timestamp).toISOString().slice(11, 16)}`;

const STATUS_BADGE: Record<AdminPaymentStatus, string> = {
    [AdminPaymentStatus.PENDING]: "act",
    [AdminPaymentStatus.PAID]: "ok",
    [AdminPaymentStatus.EXPIRED]: "idle",
    [AdminPaymentStatus.FAILED]: "hot",
};

const FILTERS = ["", ...Object.values(AdminPaymentStatus)] as const;

//-- Every payment, newest first: mana packs and bill payments. One the payment service didn't match can be accepted
//-- once the admin has found the money in the bank.
export default function AdminPaymentsPage() {
    const navigator = useNavigator();
    const go = useGo();
    const queries = navigator.getQueries();
    const status = Object.values(AdminPaymentStatus).find((value) => value === queries.status);
    const page = Math.max(1, Number(queries.page) || 1);
    const [list, setList] = useState<AdminPaymentList>();
    const [accepting, setAccepting] = useState<AdminPaymentRow>();
    const [busy, setBusy] = useState(false);

    const load = async () => setList(await getAPI(AdminApi).listPayments(page, status));

    useEffect(() => {
        setList(undefined);
        void load();
    }, [status, page]);

    const open = (next: { status?: AdminPaymentStatus; page?: number }) => {
        const params = new URLSearchParams();
        if (next.status) params.set("status", next.status);
        if (next.page && next.page > 1) params.set("page", String(next.page));
        const query = params.toString();
        navigator.navigate(query ? `/payments?${query}` : "/payments", { replace: true });
    };

    const accept = async () => {
        if (!accepting || busy) return;
        setBusy(true);
        try {
            await getAPI(AdminApi).acceptPayment(accepting.type, accepting.id);
            notify({ message: getText(<Tlt id="admin.payments.acceptedToast" />), kind: "ok" });
            setAccepting(undefined);
            await load();
        } finally {
            setBusy(false);
        }
    };

    const pages = list ? Math.max(1, Math.ceil(list.total / ADMIN_PAYMENTS_PER_PAGE)) : 1;
    const amount = (payment: AdminPaymentRow) => formatQuote(payment.amount, payment.currency);

    return (
        <div className="pg-admin-bills af-page">
            <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
                <span className="lbl"><Tlt id="admin.label" /></span>
                <h1 className="mono" style={{ margin: 0, fontSize: 26, lineHeight: "32px", fontWeight: 500, letterSpacing: "-0.01em" }}><Tlt id="admin.payments.title" /></h1>
            </div>

            <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }} role="group" aria-label={getText(<Tlt id="admin.payments.col.status" />)}>
                {FILTERS.map((value) => (
                    <button key={value || "all"} type="button" className={`chip ${(status || "") === value ? "on" : ""}`} aria-pressed={(status || "") === value} onClick={() => open({ status: value || undefined })}>
                        <Tlt id={value ? `admin.payments.status.${value}` : "admin.payments.all"} />
                    </button>
                ))}
            </div>

            <section style={{ background: "var(--bg-100)", border: "1px solid var(--line-100)", borderRadius: 4, overflowX: "auto" }} aria-label={getText(<Tlt id="admin.payments.title" />)}>
                <table style={{ minWidth: 900 }}>
                    <thead>
                        <tr>
                            <th scope="col"><Tlt id="admin.payments.col.type" /></th>
                            <th scope="col"><Tlt id="admin.payments.col.paidBy" /></th>
                            <th scope="col"><Tlt id="admin.payments.col.when" /></th>
                            <th scope="col" style={{ textAlign: "right" }}><Tlt id="admin.payments.col.amount" /></th>
                            <th scope="col"><Tlt id="admin.payments.col.status" /></th>
                            <th scope="col"><span className="sr-only"><Tlt id="admin.payments.col.action" /></span></th>
                        </tr>
                    </thead>
                    <tbody>
                        {list?.payments.map((payment) => (
                            <tr key={`${payment.type}-${payment.id}`}>
                                <td>
                                    {payment.type === AdminPaymentType.MANA ? (
                                        <>
                                            <span style={{ fontWeight: 600 }}><Tlt id="admin.payments.type.MANA" /></span>
                                            <div className="meta"><Tlt id="admin.payments.mana" data={{ mana: (payment.mana || 0).toLocaleString("en-US") }} /></div>
                                        </>
                                    ) : (
                                        <>
                                            <span style={{ fontWeight: 600 }}><Tlt id="admin.payments.type.BILL" /></span>
                                            <div className="meta">
                                                <a href={`/billing/${payment.billId}`} onClick={go(`/billing/${payment.billId}`)}>#{payment.billNumber ?? "—"}</a>
                                                {payment.method && <> · <Tlt id={`admin.payments.method.${payment.method}`} /></>}
                                            </div>
                                        </>
                                    )}
                                </td>
                                <td>
                                    <a href={`/tenants/${payment.tenantId}`} onClick={go(`/tenants/${payment.tenantId}`)} style={{ color: "var(--ink)", textDecoration: "none" }}>{payment.tenantName || payment.tenantId}</a>
                                    {payment.paidBy && <div className="meta">{payment.paidBy}</div>}
                                </td>
                                <td className="meta">
                                    <div><Tlt id="admin.payments.created" data={{ time: time(payment.createdAt) }} /></div>
                                    {payment.paidAt && <div style={{ color: "var(--ink-muted)" }}><Tlt id="admin.payments.paid" data={{ time: time(payment.paidAt) }} /></div>}
                                    {payment.acceptedBy && <div><Tlt id="admin.payments.acceptedBy" data={{ admin: payment.acceptedBy }} /></div>}
                                </td>
                                <td className="num" style={{ color: "var(--ink)", fontSize: 13 }}>
                                    {amount(payment)}
                                    {payment.paymentRef && <div className="meta">{payment.paymentRef}</div>}
                                </td>
                                <td>
                                    <span className={`b ${STATUS_BADGE[payment.status]}`}>
                                        <span className="d" />
                                        <Tlt id={`admin.payments.status.${payment.status}`} />
                                    </span>
                                </td>
                                <td style={{ textAlign: "right" }}>
                                    {payment.status !== AdminPaymentStatus.PAID && (
                                        <button className="btn secondary" type="button" style={{ height: 30, fontSize: 12 }} onClick={() => setAccepting(payment)}>
                                            <Tlt id="admin.payments.accept" />
                                        </button>
                                    )}
                                </td>
                            </tr>
                        ))}
                    </tbody>
                </table>
                {list && !list.payments.length && <p className="meta" style={{ margin: 16 }}><Tlt id="admin.payments.empty" /></p>}
            </section>

            {pages > 1 && (
                <div style={{ display: "flex", alignItems: "center", gap: 12 }}>
                    <button className="btn secondary" type="button" disabled={page <= 1} onClick={() => open({ status, page: page - 1 })}>
                        <Tlt id="admin.bills.newer" />
                    </button>
                    <span className="meta"><Tlt id="admin.bills.page" data={{ page: String(page), pages: String(pages) }} /></span>
                    <button className="btn secondary" type="button" disabled={page >= pages} onClick={() => open({ status, page: page + 1 })}>
                        <Tlt id="admin.bills.older" />
                    </button>
                </div>
            )}

            {accepting && (
                <ConfirmDialog
                    label={<Tlt id="admin.tenant.confirmLabel" />}
                    title={<Tlt id="admin.payments.acceptTitle" data={{ amount: amount(accepting), company: accepting.tenantName }} />}
                    body={<Tlt id={`admin.payments.acceptBody.${accepting.type}`} data={{ ref: accepting.paymentRef || "—" }} />}
                    confirm={<Tlt id="admin.payments.accept" />}
                    busy={busy}
                    onConfirm={accept}
                    onClose={() => setAccepting(undefined)}
                />
            )}
        </div>
    );
}
