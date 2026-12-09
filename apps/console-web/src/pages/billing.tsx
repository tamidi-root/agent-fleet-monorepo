import { getAPI } from "@clairejs/client";
import { getText, Tlt, useLanguage } from "@clairejs/react";
import { useNavigator } from "@clairejs/react-web";
import { useEffect, useState } from "react";
import { Icon } from "ui";

import { BillingApi, type BillPage, BILLS_PER_PAGE, BillState, formatCents, formatDate, formatMonth, percentOf, RealtimeEventType } from "common";

import { BudgetLimits } from "../components/billing-budget";
import { BuyManaDialog } from "../components/buy-mana-dialog";
import { useIsOwner, useReloadCompany } from "../components/console-shell";
import { InvoiceInfoDialog } from "../components/invoice-info-dialog";
import { useRealtime } from "../helpers/realtime";
import { useStore } from "../store";

import "./billing.css";

//-- this month still counting (amber), due (amber outline), overdue (red), paid (green)
export const BILL_BADGE: Record<BillState, string> = {
    [BillState.IN_PROGRESS]: "act",
    [BillState.DUE]: "hot",
    [BillState.OVERDUE]: "late",
    [BillState.PAID]: "okb",
};

export const mana = (value: number) => Math.round(value).toLocaleString("en-US");

//-- Usage & Billing (docs/platform-tokens-billing-plan.md §4.5): this month's spend, the mana left, and the company's
//-- monthly bills, newest first
const TABS = ["usage", "budget"] as const;
type Tab = (typeof TABS)[number];

export default function BillingPage() {
    const navigator = useNavigator();
    const [tab, setTab] = useState<Tab>(navigator.getQueries().tab === "budget" ? "budget" : "usage");
    const [page, setPage] = useState(1);
    const [bills, setBills] = useState<BillPage>();
    const company = useStore((store) => store.company)!;
    const reloadCompany = useReloadCompany();
    const [buying, setBuying] = useState(false);
    const [editingInvoice, setEditingInvoice] = useState(false);
    const isOwner = useIsOwner();
    const [refreshing, setRefreshing] = useState(false);
    const [language] = useLanguage();
    const refreshLabel = getText(<Tlt id="billing.tiles.manaRefresh" />, language);

    const load = async () => {
        const loaded = await getAPI(BillingApi).getBills(page);
        loaded && setBills(loaded);
    };
    useEffect(() => {
        void load();
    }, [page]);
    useRealtime([RealtimeEventType.BILLS], () => void load());
    //-- a purchase paid, or usage read from LiteLLM
    useRealtime([RealtimeEventType.MANA], () => void reloadCompany());

    const refreshMana = async () => {
        if (refreshing) return;
        setRefreshing(true);
        try {
            await getAPI(BillingApi).refreshMana();
            await reloadCompany();
        } finally {
            setRefreshing(false);
        }
    };

    const pages = bills ? Math.max(1, Math.ceil(bills.total / BILLS_PER_PAGE)) : 1;
    const open = (id?: string) => navigator.navigate(`/billing/${id || "current"}`);

    return (
        <div className="pg-billing af-page">
            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "flex-end", gap: 16, flexWrap: "wrap" }}>
                <div style={{ display: "flex", flexDirection: "column", gap: 4 }}>
                    <span className="lbl"><Tlt id="billing.label" /></span>
                    <h1 className="mono" style={{ margin: 0, fontSize: 26, lineHeight: "32px", fontWeight: 500 }}><Tlt id="billing.title" /></h1>
                </div>
                <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
                    {isOwner && (
                        <button className="btn secondary" type="button" aria-haspopup="dialog" onClick={() => setEditingInvoice(true)}>
                            <Tlt id="billing.invoiceInfo.open" />
                        </button>
                    )}
                    {company.manaLeft !== undefined && (
                        <button className="btn primary" type="button" aria-haspopup="dialog" onClick={() => setBuying(true)}>
                            <Icon name="plus" size={16} strokeWidth={2} />
                            <Tlt id="billing.mana.title" />
                        </button>
                    )}
                </div>
            </div>

            <div className="tabs" role="tablist" aria-label={getText(<Tlt id="billing.title" />, language)}>
                {TABS.map((item) => (
                    <button key={item} type="button" role="tab" className={`tab ${tab === item ? "sel" : ""}`} aria-selected={tab === item} onClick={() => setTab(item)}>
                        <Tlt id={`billing.tabs.${item}`} />
                    </button>
                ))}
            </div>

            {tab === "budget" && <BudgetLimits />}

            {tab === "usage" && (
                <>
                    <section aria-label="Usage" style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(220px, 1fr))", gap: 12 }}>
                        <a className="tile" href="/billing?tab=budget" onClick={(event) => (event.preventDefault(), setTab("budget"))}>
                            <span className="lbl"><Tlt id="billing.tiles.spend" data={{ month: formatMonth(Date.now()).split(" ")[0] }} /></span>
                            <span className="num">{formatCents(company.spendCents)}</span>
                            <span className="meta"><Tlt id="billing.tiles.spendMeta" data={{ cap: formatCents(company.capCents) }} /></span>
                            <div className="bar"><i style={{ width: `${percentOf(company.spendCents, company.capCents)}%` }} /></div>
                        </a>
                        {company.manaLeft !== undefined && (
                            <div className="tile">
                                <span className="tile-head">
                                    <span className="lbl"><Tlt id="billing.tiles.mana" /></span>
                                    <button className="tile-refresh" type="button" onClick={refreshMana} disabled={refreshing} aria-busy={refreshing} aria-label={refreshLabel} title={refreshLabel}>
                                        <Icon name="refresh" size={14} />
                                    </button>
                                </span>
                                <span className="num">{mana(Math.max(0, company.manaLeft))}</span>
                                <span className="meta">
                                    <Tlt id={company.manaLeft > 0 ? "billing.tiles.manaMeta" : "billing.tiles.manaEmpty"} data={{ usd: (Math.max(0, company.manaLeft) / 1000).toFixed(2) }} />
                                </span>
                                <div className="bar"><i className={company.manaLeft < (company.manaBought || 0) * 0.1 ? "hot" : ""} style={{ width: `${percentOf(Math.max(0, company.manaLeft), company.manaBought || 0)}%` }} /></div>
                            </div>
                        )}
                    </section>

                    <section className="card" aria-labelledby="bl-h">
                        <h2 id="bl-h" className="lbl" style={{ margin: 0 }}><Tlt id="billing.bills" /></h2>
                        <div style={{ overflowX: "auto" }}>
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
                        </div>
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
                </>
            )}
            {editingInvoice && <InvoiceInfoDialog onClose={() => setEditingInvoice(false)} />}
            {buying && <BuyManaDialog onClose={() => setBuying(false)} onPaid={() => void reloadCompany()} />}
        </div>
    );
}
