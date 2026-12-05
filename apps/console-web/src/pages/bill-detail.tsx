import { getAPI } from "@clairejs/client";
import { Tlt } from "@clairejs/react";
import { useNavigator } from "@clairejs/react-web";
import { useEffect, useState } from "react";

import { type BillDetail, BillingApi, BillState, formatCents, formatDate, formatMonth, RealtimeEventType } from "common";

import { BillPayDialog } from "../components/bill-pay-dialog";
import { useRealtime } from "../helpers/realtime";
import { BILL_BADGE, mana } from "./billing";

import "./billing.css";

//-- own-key spend, USD: small amounts stay visible
const usd = (value: number) => (value > 0 && value < 0.005 ? "<$0.01" : `$${value.toFixed(2)}`);

//-- One month's bill: the platform charges, and the mana each agent used by part (chat / task / memory)
export default function BillDetailPage() {
    const navigator = useNavigator();
    const id = String(navigator.getParams().id || "current");
    const [bill, setBill] = useState<BillDetail>();
    const [paying, setPaying] = useState(false);

    const load = async () => {
        const loaded = await getAPI(BillingApi).getBill(id);
        loaded && setBill(loaded);
    };
    useEffect(() => {
        void load();
    }, [id]);
    useRealtime([RealtimeEventType.BILLS], () => void load());

    if (!bill) return <div className="pg-billing af-page" />;

    const unpaid = bill.state === BillState.DUE || bill.state === BillState.OVERDUE;
    const sum = (rows: BillDetail["usage"]) => rows.reduce((total, row) => ({ chat: total.chat + row.chat, task: total.task + row.task, memory: total.memory + row.memory }), { chat: 0, task: 0, memory: 0 });
    const totals = sum(bill.usage);
    const ownTotals = sum(bill.ownKeyUsage);
    const period = `${formatDate(bill.periodStart)} – ${formatDate(bill.periodEnd)}`;

    return (
        <div className="pg-billing af-page">
            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "flex-end", gap: 16, flexWrap: "wrap" }}>
                <div style={{ display: "flex", flexDirection: "column", gap: 4 }}>
                    <a
                        className="mono"
                        href="/billing"
                        style={{ fontSize: 12 }}
                        onClick={(event) => {
                            event.preventDefault();
                            navigator.navigate("/billing");
                        }}>
                        ‹ <Tlt id="billing.title" />
                    </a>
                    <h1 className="mono" style={{ margin: 0, fontSize: 26, lineHeight: "32px", fontWeight: 500 }}>
                        {bill.number ? <Tlt id="billing.billTitle" data={{ number: String(bill.number), month: formatMonth(bill.periodStart) }} /> : formatMonth(bill.periodStart)}
                    </h1>
                    <span className="help">{period}</span>
                </div>
                <div style={{ display: "flex", gap: 12, alignItems: "center" }}>
                    <span className={`b ${BILL_BADGE[bill.state]}`}>
                        <span className="d" />
                        <Tlt id={`billing.state.${bill.state}`} data={{ date: formatDate(bill.paidAt ?? bill.dueAt) }} />
                    </span>
                    {unpaid && bill.id && (
                        <button className="btn primary" type="button" aria-haspopup="dialog" onClick={() => setPaying(true)}>
                            <Tlt id="billing.pay.button" data={{ amount: bill.totalQuote ? `${bill.totalQuote.toLocaleString("en-US")} ${bill.currency === "VND" ? "₫" : bill.currency}` : formatCents(bill.totalCents) }} />
                        </button>
                    )}
                </div>
            </div>

            <section className="card" aria-labelledby="bd-charges">
                <h2 id="bd-charges" className="lbl" style={{ margin: 0 }}><Tlt id="billing.platformCharges" /></h2>
                <table>
                    <tbody>
                        <tr>
                            <td><Tlt id="billing.line.agents" /></td>
                            <td><Tlt id="billing.line.agentsMeta" data={{ count: String(bill.members), days: String(bill.memberDays) }} /></td>
                            <td className="n">{formatCents(bill.memberCents)}</td>
                        </tr>
                        <tr>
                            <td><Tlt id="billing.line.computers" /></td>
                            <td><Tlt id="billing.line.computersMeta" data={{ count: String(bill.computers), days: String(bill.computerDays) }} /></td>
                            <td className="n">{formatCents(bill.computerCents)}</td>
                        </tr>
                        <tr>
                            <td><Tlt id="billing.line.storage" /></td>
                            <td><Tlt id="billing.line.storageMeta" /></td>
                            <td className="n">{formatCents(bill.storageCents)}</td>
                        </tr>
                        <tr>
                            <td><Tlt id="billing.line.vat" data={{ rate: String(bill.vatRate) }} /></td>
                            <td />
                            <td className="n">{formatCents(bill.vatCents)}</td>
                        </tr>
                    </tbody>
                    <tfoot>
                        <tr>
                            <td><Tlt id={bill.state === BillState.IN_PROGRESS ? "billing.line.totalSoFar" : "billing.line.total"} /></td>
                            <td>{bill.totalQuote ? `${bill.totalQuote.toLocaleString("en-US")} ${bill.currency === "VND" ? "₫" : bill.currency}` : ""}</td>
                            <td className="n">{formatCents(bill.totalCents)}</td>
                        </tr>
                    </tfoot>
                </table>
            </section>

            <section className="card" aria-labelledby="bd-mana">
                <h2 id="bd-mana" className="lbl" style={{ margin: 0 }}><Tlt id="billing.aiCredits" /></h2>
                {bill.usage.length ? (
                    <table>
                        <thead>
                            <tr>
                                <th><Tlt id="billing.agent" /></th>
                                <th className="n"><Tlt id="billing.part.chat" /></th>
                                <th className="n"><Tlt id="billing.part.task" /></th>
                                <th className="n"><Tlt id="billing.part.memory" /></th>
                                <th className="n"><Tlt id="billing.totalMana" /></th>
                            </tr>
                        </thead>
                        <tbody>
                            {bill.usage.map((row) => (
                                <tr key={row.agentId}>
                                    <td>{row.name}</td>
                                    <td className="n">{mana(row.chat)}</td>
                                    <td className="n">{mana(row.task)}</td>
                                    <td className="n">{mana(row.memory)}</td>
                                    <td className="n">{mana(row.chat + row.task + row.memory)}</td>
                                </tr>
                            ))}
                        </tbody>
                        <tfoot>
                            <tr>
                                <td><Tlt id="billing.line.total" /></td>
                                <td className="n">{mana(totals.chat)}</td>
                                <td className="n">{mana(totals.task)}</td>
                                <td className="n">{mana(totals.memory)}</td>
                                <td className="n">{mana(totals.chat + totals.task + totals.memory)}</td>
                            </tr>
                        </tfoot>
                    </table>
                ) : (
                    <p className="help"><Tlt id="billing.noUsage" /></p>
                )}
                <p className="help"><Tlt id="billing.bought" data={{ mana: mana(bill.manaBought), count: String(bill.purchases) }} /></p>
            </section>

            {!!bill.ownKeyUsage.length && (
                <section className="card" aria-labelledby="bd-own">
                    <h2 id="bd-own" className="lbl" style={{ margin: 0 }}><Tlt id="billing.ownKeys" /></h2>
                    <table>
                        <thead>
                            <tr>
                                <th><Tlt id="billing.agent" /></th>
                                <th className="n"><Tlt id="billing.part.chat" /></th>
                                <th className="n"><Tlt id="billing.part.task" /></th>
                                <th className="n"><Tlt id="billing.part.memory" /></th>
                                <th className="n"><Tlt id="billing.line.total" /></th>
                            </tr>
                        </thead>
                        <tbody>
                            {bill.ownKeyUsage.map((row) => (
                                <tr key={row.agentId}>
                                    <td>{row.name}</td>
                                    <td className="n">{usd(row.chat)}</td>
                                    <td className="n">{usd(row.task)}</td>
                                    <td className="n">{usd(row.memory)}</td>
                                    <td className="n">{usd(row.chat + row.task + row.memory)}</td>
                                </tr>
                            ))}
                        </tbody>
                        <tfoot>
                            <tr>
                                <td><Tlt id="billing.line.total" /></td>
                                <td className="n">{usd(ownTotals.chat)}</td>
                                <td className="n">{usd(ownTotals.task)}</td>
                                <td className="n">{usd(ownTotals.memory)}</td>
                                <td className="n">{usd(ownTotals.chat + ownTotals.task + ownTotals.memory)}</td>
                            </tr>
                        </tfoot>
                    </table>
                    <p className="help"><Tlt id="billing.ownKeysHelp" /></p>
                </section>
            )}
            {paying && bill.id && bill.number && <BillPayDialog billId={bill.id} number={bill.number} onClose={() => setPaying(false)} onPaid={() => void load()} />}
        </div>
    );
}
