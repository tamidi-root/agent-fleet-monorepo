import { getAPI } from "@clairejs/client";
import { Tlt } from "@clairejs/react";
import { useNavigator } from "@clairejs/react-web";
import { useEffect, useState } from "react";

import { BillingApi, type BillPage, BILLS_PER_PAGE, BillState, formatCents, formatDate, formatMonth, type ManaInfo, RealtimeEventType } from "common";

import { BuyManaDialog } from "../components/buy-mana-dialog";
import { useRealtime } from "../helpers/realtime";

import "./billing.css";

export const BILL_BADGE: Record<BillState, string> = {
    [BillState.IN_PROGRESS]: "idle",
    [BillState.DUE]: "hot",
    [BillState.OVERDUE]: "hot",
    [BillState.PAID]: "okb",
};

export const mana = (value: number) => Math.round(value).toLocaleString("en-US");

//-- Billing (docs/platform-tokens-billing-plan.md §4.5): the company's monthly bills, newest first
export default function BillingPage() {
    const navigator = useNavigator();
    const [page, setPage] = useState(1);
    const [bills, setBills] = useState<BillPage>();
    const [info, setInfo] = useState<ManaInfo>();
    const [buying, setBuying] = useState(false);

    const load = async () => {
        const [loaded, mana] = await Promise.all([getAPI(BillingApi).getBills(page), getAPI(BillingApi).getMana()]);
        loaded && setBills(loaded);
        mana && setInfo(mana);
    };
    useEffect(() => {
        void load();
    }, [page]);
    useRealtime([RealtimeEventType.BILLS, RealtimeEventType.MANA], () => void load());

    const pages = bills ? Math.max(1, Math.ceil(bills.total / BILLS_PER_PAGE)) : 1;
    const open = (id?: string) => navigator.navigate(`/billing/${id || "current"}`);

    return (
        <div className="pg-billing af-page">
            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "flex-end", gap: 16, flexWrap: "wrap" }}>
                <div style={{ display: "flex", flexDirection: "column", gap: 4 }}>
                    <span className="lbl"><Tlt id="billing.label" /></span>
                    <h1 className="mono" style={{ margin: 0, fontSize: 26, lineHeight: "32px", fontWeight: 500 }}><Tlt id="billing.title" /></h1>
                </div>
                {info?.enabled && (
                    <div style={{ display: "flex", gap: 12, alignItems: "center" }}>
                        <span className="mono" style={{ fontSize: 13 }}><Tlt id="billing.manaLeft" data={{ mana: mana(Math.max(0, info.manaLeft)) }} /></span>
                        <button className="btn secondary" type="button" aria-haspopup="dialog" onClick={() => setBuying(true)}><Tlt id="billing.mana.title" /></button>
                    </div>
                )}
            </div>

            <section className="card" aria-labelledby="bl-h">
                <h2 id="bl-h" className="lbl" style={{ margin: 0 }}><Tlt id="billing.bills" /></h2>
                <table>
                    <thead>
                        <tr>
                            <th>#</th>
                            <th><Tlt id="billing.period" /></th>
                            <th className="n"><Tlt id="billing.charges" /></th>
                            <th className="n"><Tlt id="billing.manaUsed" /></th>
                            <th><Tlt id="billing.status" /></th>
                        </tr>
                    </thead>
                    <tbody>
                        {bills?.bills.map((bill) => (
                            <tr
                                key={bill.id || "current"}
                                className="go"
                                tabIndex={0}
                                onClick={() => open(bill.id)}
                                onKeyDown={(event) => (event.key === "Enter" || event.key === " ") && (event.preventDefault(), open(bill.id))}>
                                <td className="mono">{bill.number ?? "—"}</td>
                                <td>{formatMonth(bill.periodStart)}</td>
                                <td className="n">
                                    {bill.state === BillState.IN_PROGRESS ? <Tlt id="billing.soFar" data={{ amount: formatCents(bill.totalCents) }} /> : formatCents(bill.totalCents)}
                                </td>
                                <td className="n">{mana(bill.manaUsed)}</td>
                                <td>
                                    <span className={`b ${BILL_BADGE[bill.state]}`}>
                                        <span className="d" />
                                        <Tlt id={`billing.state.${bill.state}`} data={{ date: formatDate(bill.paidAt ?? bill.dueAt) }} />
                                    </span>
                                </td>
                            </tr>
                        ))}
                    </tbody>
                </table>
                {pages > 1 && (
                    <nav className="pager" aria-label="Pages">
                        {Array.from({ length: pages }, (_, index) => index + 1).map((number) => (
                            <button key={number} className={`btn sm ${number === page ? "secondary" : "ghost"}`} type="button" aria-current={number === page ? "page" : undefined} onClick={() => setPage(number)}>
                                {number}
                            </button>
                        ))}
                    </nav>
                )}
            </section>
            {buying && <BuyManaDialog onClose={() => setBuying(false)} onPaid={() => void load()} />}
        </div>
    );
}
