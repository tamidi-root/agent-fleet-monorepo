import { getAPI } from "@clairejs/client";
import { getText, Tlt } from "@clairejs/react";
import { useEffect, useState } from "react";
import { Icon } from "ui";

import { BillingApi, type BillPayment, RealtimeEventType } from "common";

import { notify } from "../helpers/notify";
import { useRealtime } from "../helpers/realtime";
import { PaymentQr } from "./payment-qr";

import "./buy-mana.css";

//-- Pay a bill: the transfer's QR (made once per bill), waiting until the payment arrives
export function BillPayDialog({ billId, number, onClose, onPaid }: { billId: string; number: number; onClose: () => void; onPaid: () => void }) {
    const [payment, setPayment] = useState<BillPayment>();

    useEffect(() => {
        getAPI(BillingApi).payBill(billId).then((made) => made && setPayment(made));
    }, [billId]);

    useEffect(() => {
        const onKey = (event: KeyboardEvent) => event.key === "Escape" && onClose();
        window.addEventListener("keydown", onKey);
        return () => window.removeEventListener("keydown", onKey);
    }, [onClose]);

    const check = async () => {
        if (!payment || payment.paid) return;
        const latest = await getAPI(BillingApi).getBillPayment(billId);
        if (latest) {
            setPayment(latest);
            if (latest.paid) {
                notify({ message: getText(<Tlt id="billing.pay.paid" data={{ number: String(number) }} />), kind: "ok" });
                onPaid();
            }
        }
    };
    useRealtime([RealtimeEventType.BILLS], () => void check(), undefined, !!payment);
    useEffect(() => {
        if (!payment || payment.paid) return;
        const timer = window.setInterval(() => void check(), 5000);
        return () => window.clearInterval(timer);
    });

    return (
        <div className="mana-dlg" onClick={(event) => event.target === event.currentTarget && onClose()}>
            <section role="dialog" aria-modal="true" aria-labelledby="bp-h" className="dialog">
                <div style={{ display: "flex", justifyContent: "space-between", alignItems: "flex-start", gap: 12 }}>
                    <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
                        <span className="lbl"><Tlt id="billing.label" /></span>
                        <h2 id="bp-h" className="mono" style={{ margin: 0, fontSize: 20, lineHeight: "28px", fontWeight: 500 }}><Tlt id="billing.pay.title" data={{ number: String(number) }} /></h2>
                    </div>
                    <button className="btn ghost" type="button" aria-label={getText(<Tlt id="billing.mana.close" />)} onClick={onClose} style={{ width: 32, padding: 0 }}>
                        <Icon name="close" size={16} />
                    </button>
                </div>
                {payment && (
                    <>
                        <PaymentQr
                            qrUrl={payment.qrUrl}
                            bankName={payment.bankName}
                            bankAccountNumber={payment.bankAccountNumber}
                            accountHolderName={payment.accountHolderName}
                            amount={payment.total}
                            currency={payment.currency}
                            memo={payment.paymentRef}
                            state={payment.paid ? "paid" : "waiting"}
                            status={<Tlt id={payment.paid ? "billing.pay.done" : "billing.pay.waiting"} />}
                        />
                        <div style={{ display: "flex", justifyContent: "flex-end" }}>
                            <button className="btn secondary" type="button" onClick={onClose}><Tlt id={payment.paid ? "billing.mana.done" : "billing.mana.later"} /></button>
                        </div>
                    </>
                )}
            </section>
        </div>
    );
}
