import { getAPI } from "@clairejs/client";
import { getText, Tlt } from "@clairejs/react";
import { useEffect, useState } from "react";
import { Fields, Icon } from "ui";

import { BillingApi, invoiceInfoProblem } from "common";

import { notify } from "../helpers/notify";

import "./invoice-info.css";

//-- Tax invoice info: the buyer on the company's VAT e-invoices (legal name, address, tax code). Tenant owner only.
export function InvoiceInfoDialog({ onClose }: { onClose: () => void }) {
    const [loaded, setLoaded] = useState(false);
    const [name, setName] = useState("");
    const [address, setAddress] = useState("");
    const [taxCode, setTaxCode] = useState("");
    const [saving, setSaving] = useState(false);

    useEffect(() => {
        getAPI(BillingApi)
            .getInvoiceInfo()
            .then((info) => {
                setName(info?.name || "");
                setAddress(info?.address || "");
                setTaxCode(info?.taxCode || "");
                setLoaded(true);
            });
    }, []);

    useEffect(() => {
        const onKey = (event: KeyboardEvent) => event.key === "Escape" && onClose();
        window.addEventListener("keydown", onKey);
        return () => window.removeEventListener("keydown", onKey);
    }, [onClose]);

    const save = async () => {
        if (saving) return;
        const info = { name: name.trim() || undefined, address: address.trim() || undefined, taxCode: taxCode.replace(/\s+/g, "") || undefined };
        const problem = invoiceInfoProblem(info);
        if (problem) {
            notify({ message: getText(<Tlt id={`billing.invoiceInfo.${problem === "taxCode" ? "badTaxCode" : problem}`} />), kind: "error" });
            return;
        }
        setSaving(true);
        try {
            if (await getAPI(BillingApi).saveInvoiceInfo(info)) {
                notify({ message: getText(<Tlt id="billing.invoiceInfo.saved" />), kind: "ok" });
                onClose();
            }
        } finally {
            setSaving(false);
        }
    };

    return (
        <div className="inv-dlg" onClick={(event) => event.target === event.currentTarget && onClose()}>
            <section role="dialog" aria-modal="true" aria-labelledby="ii-h" className="dialog">
                <div style={{ display: "flex", justifyContent: "space-between", alignItems: "flex-start", gap: 12 }}>
                    <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
                        <span className="lbl"><Tlt id="billing.invoiceInfo.label" /></span>
                        <h2 id="ii-h" className="mono" style={{ margin: 0, fontSize: 20, lineHeight: "28px", fontWeight: 500 }}><Tlt id="billing.invoiceInfo.title" /></h2>
                        <p className="help"><Tlt id="billing.invoiceInfo.help" /></p>
                    </div>
                    <button className="btn ghost" type="button" aria-label={getText(<Tlt id="billing.mana.close" />)} onClick={onClose} style={{ width: 32, padding: 0 }}>
                        <Icon name="close" size={16} />
                    </button>
                </div>
                <form
                    style={{ display: "flex", flexDirection: "column", gap: 18 }}
                    onSubmit={(event) => {
                        event.preventDefault();
                        void save();
                    }}>
                    <Fields busy={saving}>
                    <div className="f">
                        <label className="lbl" htmlFor="ii-name"><Tlt id="billing.invoiceInfo.name" /></label>
                        <input className="in" id="ii-name" value={name} onChange={(event) => setName(event.target.value)} disabled={!loaded} maxLength={256} autoComplete="organization" autoFocus />
                    </div>
                    <div className="f">
                        <label className="lbl" htmlFor="ii-address"><Tlt id="billing.invoiceInfo.address" /></label>
                        <input className="in" id="ii-address" value={address} onChange={(event) => setAddress(event.target.value)} disabled={!loaded} maxLength={512} autoComplete="street-address" />
                    </div>
                    <div className="f">
                        <label className="lbl" htmlFor="ii-tax"><Tlt id="billing.invoiceInfo.taxCode" /></label>
                        <input className="in mono" id="ii-tax" value={taxCode} onChange={(event) => setTaxCode(event.target.value)} disabled={!loaded} maxLength={16} inputMode="numeric" autoComplete="off" spellCheck={false} placeholder="0123456789" />
                        <span className="help"><Tlt id="billing.invoiceInfo.taxCodeHelp" /></span>
                    </div>
                    </Fields>
                    <div style={{ display: "flex", justifyContent: "flex-end", gap: 8 }}>
                        <button className="btn ghost" type="button" onClick={onClose}><Tlt id="billing.mana.cancel" /></button>
                        <button className="btn primary" type="submit" disabled={!loaded || saving} aria-busy={saving}><Tlt id="billing.invoiceInfo.save" /></button>
                    </div>
                </form>
            </section>
        </div>
    );
}
