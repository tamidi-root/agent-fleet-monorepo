import { getText, Tlt } from "@clairejs/react";
import { useState, type ReactNode } from "react";
import { Icon } from "ui";

interface Props {
    qrUrl?: string;
    bankName?: string;
    bankAccountNumber?: string;
    accountHolderName?: string;
    amount: number;
    currency: string;
    memo: string;
    status: ReactNode;
    state: "waiting" | "paid" | "expired";
}

const money = (amount: number, currency: string) => `${amount.toLocaleString("en-US")} ${currency === "VND" ? "₫" : currency}`;

//-- A bank transfer to make: the VietQR beside what to type by hand, each copyable; the memo matches the payment
function Copy({ value }: { value: string }) {
    const [copied, setCopied] = useState(false);
    const label = getText(<Tlt id={copied ? "billing.mana.copied" : "billing.mana.copy"} />);
    return (
        <button
            className="copy"
            type="button"
            aria-label={label}
            title={label}
            onClick={() => {
                void navigator.clipboard.writeText(value);
                setCopied(true);
                window.setTimeout(() => setCopied(false), 1500);
            }}>
            <Icon name={copied ? "check" : "copy"} size={16} />
        </button>
    );
}

export function PaymentQr({ qrUrl, bankName, bankAccountNumber, accountHolderName, amount, currency, memo, status, state }: Props) {
    return (
        <>
            <div className="qr">
                {qrUrl && <img src={qrUrl} alt={getText(<Tlt id="billing.mana.qrAlt" />)} />}
                <div className="pay-rows">
                    {bankName && (
                        <div className="pay-row">
                            <span className="lbl"><Tlt id="billing.mana.bank" /></span>
                            <span className="pay-val">{bankName}</span>
                        </div>
                    )}
                    {bankAccountNumber && (
                        <div className="pay-row">
                            <span className="lbl"><Tlt id="billing.mana.account" /></span>
                            <span className="pay-val">
                                <span>
                                    {bankAccountNumber}
                                    {accountHolderName && <span className="holder">{accountHolderName}</span>}
                                </span>
                                <Copy value={bankAccountNumber} />
                            </span>
                        </div>
                    )}
                    <div className="pay-row">
                        <span className="lbl"><Tlt id="billing.mana.amount" /></span>
                        <span className="pay-val amount">
                            {money(amount, currency)}
                            <Copy value={String(amount)} />
                        </span>
                    </div>
                    <div className="pay-row">
                        <span className="lbl"><Tlt id="billing.mana.memo" /></span>
                        <span className="pay-val memo">
                            {memo}
                            <Copy value={memo} />
                        </span>
                    </div>
                </div>
            </div>
            <p className="pay-status" role="status">
                <span className={`dot ${state}`} aria-hidden="true" />
                {status}
            </p>
        </>
    );
}
