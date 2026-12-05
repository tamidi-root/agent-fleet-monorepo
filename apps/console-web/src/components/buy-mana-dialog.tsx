import { getAPI } from "@clairejs/client";
import { getText, Tlt } from "@clairejs/react";
import { useEffect, useState } from "react";
import { Icon } from "ui";

import { BillingApi, type ManaInfo, type ManaPurchaseInfo, ManaPurchaseStatus, RealtimeEventType } from "common";

import { notify } from "../helpers/notify";
import { useRealtime } from "../helpers/realtime";

import "./buy-mana.css";

const money = (amount: number, currency: string) => `${amount.toLocaleString("en-US")} ${currency === "VND" ? "₫" : currency}`;
const mana = (value: number) => value.toLocaleString("en-US");

//-- Buy mana (docs/platform-tokens-billing-plan.md §4.2): a pack, then the transfer's QR until the payment arrives.
export function BuyManaDialog({ onClose, onPaid }: { onClose: () => void; onPaid: () => void }) {
    const [info, setInfo] = useState<ManaInfo>();
    const [usd, setUsd] = useState(10);
    const [purchase, setPurchase] = useState<ManaPurchaseInfo>();
    const [paying, setPaying] = useState(false);

    useEffect(() => {
        getAPI(BillingApi).getMana().then((loaded) => loaded && setInfo(loaded));
    }, []);

    useEffect(() => {
        const onKey = (event: KeyboardEvent) => event.key === "Escape" && onClose();
        window.addEventListener("keydown", onKey);
        return () => window.removeEventListener("keydown", onKey);
    }, [onClose]);

    const check = async () => {
        if (!purchase || purchase.status === ManaPurchaseStatus.PAID) return;
        const latest = await getAPI(BillingApi).getPurchase(purchase.id);
        if (latest) {
            setPurchase(latest);
            if (latest.status === ManaPurchaseStatus.PAID) {
                notify({ message: getText(<Tlt id="billing.mana.added" data={{ mana: mana(latest.mana) }} />), kind: "ok" });
                onPaid();
            }
        }
    };

    //-- the payment arrives by webhook: told live, and checked every few seconds in case the live event is missed
    useRealtime([RealtimeEventType.MANA], () => void check(), undefined, !!purchase);
    useEffect(() => {
        if (!purchase || purchase.status === ManaPurchaseStatus.PAID) return;
        const timer = window.setInterval(() => void check(), 5000);
        return () => window.clearInterval(timer);
    });

    const pay = async () => {
        setPaying(true);
        try {
            const created = await getAPI(BillingApi).buyMana({ usd });
            created && setPurchase(created);
        } finally {
            setPaying(false);
        }
    };

    const pack = info?.packs.find((item) => item.usd === usd);

    return (
        <div className="mana-dlg" onClick={(event) => event.target === event.currentTarget && onClose()}>
            <section role="dialog" aria-modal="true" aria-labelledby="bm-h" className="dialog">
                <div style={{ display: "flex", justifyContent: "space-between", alignItems: "flex-start", gap: 12 }}>
                    <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
                        <span className="lbl"><Tlt id="billing.mana.label" /></span>
                        <h2 id="bm-h" className="mono" style={{ margin: 0, fontSize: 20, lineHeight: "28px", fontWeight: 500 }}>
                            <Tlt id={purchase ? "billing.mana.scanTitle" : "billing.mana.title"} />
                        </h2>
                        {!purchase && <p className="help"><Tlt id="billing.mana.help" /></p>}
                    </div>
                    <button className="btn ghost" type="button" aria-label={getText(<Tlt id="billing.mana.close" />)} onClick={onClose} style={{ width: 32, padding: 0 }}>
                        <Icon name="close" size={16} />
                    </button>
                </div>

                {!purchase && info && (
                    <>
                        <div role="radiogroup" aria-label={getText(<Tlt id="billing.mana.packs" />)} className="packs">
                            {info.packs.map((item) => (
                                <button key={item.usd} type="button" role="radio" aria-checked={item.usd === usd} className={`pack ${item.usd === usd ? "on" : ""}`} onClick={() => setUsd(item.usd)}>
                                    <b>${item.usd}</b>
                                    <span><Tlt id="billing.mana.packMana" data={{ mana: mana(item.mana) }} /></span>
                                    <span>{money(item.amount, info.currency)}</span>
                                </button>
                            ))}
                        </div>
                        <p className="help"><Tlt id="billing.mana.privacy" /></p>
                        {pack && (
                            <div className="sum">
                                <Tlt id="billing.mana.sum" data={{ mana: mana(pack.mana), amount: money(pack.amount, info.currency), rate: String(info.vatRate), vat: money(pack.vat, info.currency), total: money(pack.total, info.currency) }} />
                            </div>
                        )}
                        {!info.paymentsOpen && <p className="help"><Tlt id="billing.mana.closed" /></p>}
                        <div style={{ display: "flex", justifyContent: "flex-end", gap: 8 }}>
                            <button className="btn ghost" type="button" onClick={onClose}><Tlt id="billing.mana.cancel" /></button>
                            <button className="btn primary" type="button" disabled={!pack || !info.paymentsOpen || !info.enabled || paying} onClick={pay}>
                                <Tlt id="billing.mana.pay" data={{ total: pack ? money(pack.total, info.currency) : "" }} />
                            </button>
                        </div>
                    </>
                )}

                {purchase && (
                    <>
                        <div className="qr">
                            {purchase.qrUrl && <img src={purchase.qrUrl} alt={getText(<Tlt id="billing.mana.qrAlt" />)} />}
                            <dl>
                                {purchase.bankName && (<><dt><Tlt id="billing.mana.bank" /></dt><dd>{purchase.bankName}</dd></>)}
                                {purchase.bankAccountNumber && (<><dt><Tlt id="billing.mana.account" /></dt><dd>{purchase.bankAccountNumber}{purchase.accountHolderName ? ` · ${purchase.accountHolderName}` : ""}</dd></>)}
                                <dt><Tlt id="billing.mana.amount" /></dt>
                                <dd>{money(purchase.total, purchase.currency)}</dd>
                                <dt><Tlt id="billing.mana.memo" /></dt>
                                <dd>
                                    {purchase.paymentRef}
                                    <button className="btn ghost sm" type="button" onClick={() => void navigator.clipboard.writeText(purchase.paymentRef)}><Tlt id="billing.mana.copy" /></button>
                                </dd>
                            </dl>
                        </div>
                        <p className="help" role="status">
                            <Tlt id={purchase.status === ManaPurchaseStatus.PAID ? "billing.mana.paid" : purchase.status === ManaPurchaseStatus.EXPIRED ? "billing.mana.expired" : "billing.mana.waiting"} data={{ mana: mana(purchase.mana) }} />
                        </p>
                        <div style={{ display: "flex", justifyContent: "flex-end" }}>
                            <button className="btn secondary" type="button" onClick={onClose}><Tlt id={purchase.status === ManaPurchaseStatus.PAID ? "billing.mana.done" : "billing.mana.later"} /></button>
                        </div>
                    </>
                )}
            </section>
        </div>
    );
}
