import { getAPI } from "@clairejs/client";
import { getText, Tlt } from "@clairejs/react";
import { useNavigator } from "@clairejs/react-web";
import { useEffect, useState } from "react";

import { AdminApi, type AdminBillDetail, BillPaymentAttemptStatus, BillState, formatCents } from "common";

import { BillStateBadge, ConfirmDialog, formatQuote, useGo, utcDay, utcMonth, utcMonthYear } from "../components/admin-ui";
import { Loading } from "../components/loading";
import { notify } from "../helpers/notify";

import "./admin-bills.css";

const day = (timestamp: number) => `${utcDay(timestamp)} ${utcMonth(timestamp)} ${new Date(timestamp).getUTCFullYear()}`;
const time = (timestamp: number) => `${day(timestamp)} ${new Date(timestamp).toISOString().slice(11, 16)} UTC`;
const mana = (value: number) => Math.round(value).toLocaleString("en-US");

const PAYMENT_BADGE: Record<BillPaymentAttemptStatus, string> = {
    [BillPaymentAttemptStatus.PENDING]: "act",
    [BillPaymentAttemptStatus.PAID]: "ok",
    [BillPaymentAttemptStatus.FAILED]: "hot",
};

//-- One issued bill: what it charges, the mana used that month, and every try at paying it.
export default function AdminBillPage() {
    const navigator = useNavigator();
    const go = useGo();
    const id = navigator.getParams().id;
    const [bill, setBill] = useState<AdminBillDetail>();
    const [confirming, setConfirming] = useState(false);
    const [busy, setBusy] = useState(false);

    useEffect(() => {
        (async () => setBill(await getAPI(AdminApi).getBill(id)))();
    }, [id]);

    if (!bill) {
        return <div className="pg-admin-bills af-page"><Loading page /></div>;
    }

    const unpaid = bill.state === BillState.DUE || bill.state === BillState.OVERDUE;
    const subtotal = bill.memberCents + bill.computerCents + bill.storageCents;

    const markPaid = async () => {
        if (busy) return;
        setBusy(true);
        try {
            const updated = await getAPI(AdminApi).markPaidBill(bill.id);
            if (updated) {
                setBill(updated);
                notify({ message: getText(<Tlt id="admin.tenant.bill.paidToast" data={{ number: String(bill.number) }} />), kind: "ok" });
            }
            setConfirming(false);
        } finally {
            setBusy(false);
        }
    };

    const line = (label: React.ReactNode, detail: React.ReactNode, amount: React.ReactNode, strong?: boolean) => (
        <div className="kv">
            <span>{label}{detail && <span className="meta"> · {detail}</span>}</span>
            <span className="val" style={strong ? { fontWeight: 600 } : undefined}>{amount}</span>
        </div>
    );

    return (
        <div className="pg-admin-bills af-page">
            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "flex-end", gap: 16, flexWrap: "wrap" }}>
                <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
                    <span className="lbl">
                        <a href="/billing" onClick={go("/billing")} style={{ color: "var(--ink-muted)", textDecoration: "none" }}><Tlt id="admin.bills.title" /></a> / #{bill.number}
                    </span>
                    <div style={{ display: "flex", gap: 12, alignItems: "center", flexWrap: "wrap" }}>
                        <h1 className="mono" style={{ margin: 0, fontSize: 26, lineHeight: "32px", fontWeight: 500, letterSpacing: "-0.01em" }}>
                            {bill.tenantName} · {utcMonthYear(bill.periodEnd)}
                        </h1>
                        <BillStateBadge state={bill.state} />
                    </div>
                    <span className="meta">
                        <a href={`/tenants/${bill.tenantId}`} onClick={go(`/tenants/${bill.tenantId}`)}><Tlt id="admin.bill.openTenant" /></a>
                        {" · "}
                        <a href={`/billing?tenant=${bill.tenantId}`} onClick={go(`/billing?tenant=${bill.tenantId}`)}><Tlt id="admin.bill.tenantBills" /></a>
                    </span>
                </div>
                {unpaid && (
                    <button className="btn secondary" type="button" onClick={() => setConfirming(true)}>
                        <Tlt id="admin.tenant.bill.markPaid" />
                    </button>
                )}
            </div>

            <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(min(340px, 100%), 1fr))", gap: 20, alignItems: "stretch" }}>
                <section className="panel" aria-labelledby="bc-h">
                    <div className="ph"><h2 id="bc-h" className="lbl" style={{ margin: 0 }}><Tlt id="admin.bill.charges" /></h2></div>
                    {line(<Tlt id="admin.tenant.billing.members" />, <Tlt id="admin.tenant.billing.days" data={{ count: String(bill.members), days: String(bill.memberDays) }} />, formatCents(bill.memberCents))}
                    {line(<Tlt id="admin.tenant.billing.computers" />, <Tlt id="admin.tenant.billing.days" data={{ count: String(bill.computers), days: String(bill.computerDays) }} />, formatCents(bill.computerCents))}
                    {line(<Tlt id="admin.bill.storage" />, null, formatCents(bill.storageCents))}
                    {line(<Tlt id="admin.bill.subtotal" />, formatQuote(bill.amountQuote, bill.currency), formatCents(subtotal))}
                    {line(<Tlt id="admin.bill.vat" data={{ rate: String(bill.vatRate) }} />, formatQuote(bill.vatQuote, bill.currency), formatCents(bill.vatCents))}
                    {line(<Tlt id="admin.bill.total" />, null, <>{formatCents(bill.totalCents)} · {formatQuote(bill.totalQuote, bill.currency)}</>, true)}
                </section>

                <section className="panel" aria-labelledby="bs-h">
                    <div className="ph"><h2 id="bs-h" className="lbl" style={{ margin: 0 }}><Tlt id="admin.bill.summary" /></h2></div>
                    {line(<Tlt id="admin.bill.period" />, null, `${day(bill.periodStart)} – ${day(bill.periodEnd)}`)}
                    {line(<Tlt id="admin.tenant.billing.issued" />, null, day(bill.issuedAt))}
                    {line(<Tlt id="admin.bill.due" />, null, day(bill.dueAt))}
                    {line(<Tlt id="admin.bill.paid" />, null, bill.paidAt ? day(bill.paidAt) : "—")}
                    {line(<Tlt id="admin.bill.memo" />, null, bill.paymentRef || "—")}
                    {line(<Tlt id="admin.bill.invoice" />, null, bill.invoiceStatus ? <>{bill.invoiceNo && `${bill.invoiceNo} · `}<Tlt id={`admin.bill.invoiceStatus.${bill.invoiceStatus}`} /></> : "—")}
                </section>

                <section className="panel" aria-labelledby="bm-h">
                    <div className="ph"><h2 id="bm-h" className="lbl" style={{ margin: 0 }}><Tlt id="admin.bill.mana" /></h2></div>
                    {line(<Tlt id="admin.bill.mana.chat" />, null, mana(bill.manaChat))}
                    {line(<Tlt id="admin.bill.mana.task" />, null, mana(bill.manaTask))}
                    {line(<Tlt id="admin.bill.mana.memory" />, null, mana(bill.manaMemory))}
                    {line(<Tlt id="admin.bill.mana.used" />, null, mana(bill.manaUsed), true)}
                    {line(<Tlt id="admin.bill.mana.bought" />, null, mana(bill.manaBought))}
                    <span className="meta"><Tlt id="admin.bill.mana.foot" /></span>
                </section>
            </div>

            <section className="panel" aria-labelledby="bp-h">
                <div className="ph"><h2 id="bp-h" className="lbl" style={{ margin: 0 }}><Tlt id="admin.bill.payments" /></h2></div>
                {bill.payments.length ? (
                    <div style={{ overflowX: "auto" }}>
                        <table style={{ minWidth: 760 }}>
                            <thead>
                                <tr>
                                    <th scope="col"><Tlt id="admin.bill.payments.when" /></th>
                                    <th scope="col"><Tlt id="admin.bill.payments.method" /></th>
                                    <th scope="col"><Tlt id="admin.bills.col.status" /></th>
                                    <th scope="col" style={{ textAlign: "right" }}><Tlt id="admin.bills.col.amount" /></th>
                                    <th scope="col"><Tlt id="admin.bill.payments.details" /></th>
                                </tr>
                            </thead>
                            <tbody>
                                {bill.payments.map((payment) => (
                                    <tr key={payment.id}>
                                        <td className="mono" style={{ fontSize: 12 }}>
                                            {time(payment.createdAt)}
                                            {payment.paidAt && payment.paidAt !== payment.createdAt && <div className="meta"><Tlt id="admin.tenant.billing.paidOn" data={{ date: time(payment.paidAt) }} /></div>}
                                        </td>
                                        <td><Tlt id={`admin.bill.method.${payment.method}`} /></td>
                                        <td>
                                            <span className={`b ${PAYMENT_BADGE[payment.status]}`}><span className="d" /><Tlt id={`admin.bill.paymentStatus.${payment.status}`} /></span>
                                        </td>
                                        <td className="num">
                                            {formatQuote(payment.amount, payment.currency)}
                                            {payment.receivedAmount !== undefined && payment.receivedAmount !== payment.amount && (
                                                <div className="meta" style={{ color: "var(--danger)" }}>
                                                    <Tlt id="admin.bill.payments.received" data={{ amount: formatQuote(payment.receivedAmount, payment.currency) }} />
                                                </div>
                                            )}
                                        </td>
                                        <td className="meta">
                                            {[payment.paymentRef, payment.gateway, payment.transactionId].filter(Boolean).join(" · ")}
                                            {payment.byAdmin && <Tlt id="admin.bill.payments.byAdmin" data={{ admin: payment.byAdmin }} />}
                                            {payment.error && <div style={{ color: "var(--danger)" }}>{payment.error}</div>}
                                        </td>
                                    </tr>
                                ))}
                            </tbody>
                        </table>
                    </div>
                ) : (
                    <p className="meta" style={{ margin: 0 }}><Tlt id={bill.paidAt ? "admin.bill.payments.beforeLog" : "admin.bill.payments.none"} /></p>
                )}
            </section>

            {confirming && (
                <ConfirmDialog
                    label={<Tlt id="admin.tenant.confirmLabel" />}
                    title={<Tlt id="admin.tenant.bill.markPaidTitle" data={{ number: String(bill.number), amount: formatQuote(bill.totalQuote, bill.currency) || formatCents(bill.totalCents) }} />}
                    body={<Tlt id="admin.tenant.bill.markPaidBody" />}
                    confirm={<Tlt id="admin.tenant.bill.markPaid" />}
                    busy={busy}
                    onConfirm={markPaid}
                    onClose={() => setConfirming(false)}
                />
            )}
        </div>
    );
}
