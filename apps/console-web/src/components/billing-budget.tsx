import { getAPI } from "@clairejs/client";
import { getText, Tlt } from "@clairejs/react";
import { useEffect, useState } from "react";
import { Fields, Icon } from "ui";

import { CompanySettingsApi, formatCents, percentOf, type SettingsAi } from "common";

import { notify } from "../helpers/notify";
import { useReloadCompany } from "./console-shell";

//-- $300 for whole dollars, $42.10 otherwise
const dollars = (cents: number) => (cents % 100 ? formatCents(cents) : `$${cents / 100}`);

//-- "$300", "300", "42.10" → cents; "80%" → 80
const parseAmount = (value: string) => {
    const number = Number(value.replace(/[$,%\s]/g, ""));
    return value.trim() && Number.isFinite(number) && number >= 0 ? number : undefined;
};

//-- Usage & Billing → Budget limits: the company's monthly cap, the default agent budget and when to warn
export function BudgetLimits() {
    const reloadCompany = useReloadCompany();
    const [ai, setAi] = useState<SettingsAi>();
    const [cap, setCap] = useState("");
    const [agentBudget, setAgentBudget] = useState("");
    const [warnAt, setWarnAt] = useState("");
    const [editing, setEditing] = useState(false);
    const [saving, setSaving] = useState(false);

    const show = (loaded: SettingsAi) => {
        setAi(loaded);
        setCap(dollars(loaded.capCents));
        setAgentBudget(dollars(loaded.agentBudgetCents));
        setWarnAt(`${loaded.warnAtPct}%`);
    };

    const cancel = () => {
        if (ai) show(ai);
        setEditing(false);
    };

    useEffect(() => {
        (async () => {
            const settings = await getAPI(CompanySettingsApi).getSettings();
            if (settings) show(settings.ai);
        })();
    }, []);

    const save = async () => {
        if (saving) return;
        const capValue = parseAmount(cap);
        const agentValue = parseAmount(agentBudget);
        const warnValue = parseAmount(warnAt);

        if (
            capValue === undefined ||
            agentValue === undefined ||
            warnValue === undefined ||
            !Number.isInteger(warnValue) ||
            warnValue < 1 ||
            warnValue > 100
        ) {
            notify({ message: getText(<Tlt id="billing.budget.invalid" />) });
            return;
        }

        setSaving(true);
        try {
            const saved = await getAPI(CompanySettingsApi).saveBudget({
                capCents: Math.round(capValue * 100),
                agentBudgetCents: Math.round(agentValue * 100),
                warnAtPct: warnValue,
            });
            if (saved) {
                show(saved);
                setEditing(false);
                notify({ message: getText(<Tlt id="billing.budget.saved" />), kind: "ok" });
                void reloadCompany();
            }
        } finally {
            setSaving(false);
        }
    };

    if (!ai) return null;
    const spent = percentOf(ai.spentCents, ai.capCents);

    const keys = (event: React.KeyboardEvent) => {
        if (event.key === "Enter") void save();
        if (event.key === "Escape") cancel();
    };

    return (
        <section className="card" aria-labelledby="bu-h">
            <div className="ch">
                <h2 id="bu-h" className="lbl" style={{ margin: 0 }}><Tlt id="billing.budget.title" /></h2>
                {editing ? (
                    <span style={{ display: "flex", gap: 8 }}>
                        <button className="btn ghost sm" type="button" disabled={saving} onClick={cancel}><Tlt id="billing.budget.cancel" /></button>
                        <button className="btn primary sm" type="button" disabled={saving} aria-busy={saving} onClick={save}><Tlt id="billing.budget.save" /></button>
                    </span>
                ) : (
                    <button className="btn ghost sm" type="button" onClick={() => setEditing(true)}>
                        <Icon name="edit" size={14} />
                        <Tlt id="billing.budget.edit" />
                    </button>
                )}
            </div>
            <Fields busy={saving}>
            <div className="kv">
                <label htmlFor="b1"><Tlt id="billing.budget.cap" /></label>
                {editing ? (
                    <input className="amt" id="b1" value={cap} onChange={(event) => setCap(event.target.value)} onKeyDown={keys} inputMode="decimal" />
                ) : (
                    <span className="mono" style={{ fontSize: 13 }}>{cap}</span>
                )}
            </div>
            <div className="kv">
                <label htmlFor="b2"><Tlt id="billing.budget.agent" /></label>
                {editing ? (
                    <input className="amt" id="b2" value={agentBudget} onChange={(event) => setAgentBudget(event.target.value)} onKeyDown={keys} inputMode="decimal" />
                ) : (
                    <span className="mono" style={{ fontSize: 13 }}>{agentBudget}</span>
                )}
            </div>
            <div className="kv">
                <label htmlFor="b3"><Tlt id="billing.budget.warn" /></label>
                {editing ? (
                    <input className="amt" id="b3" value={warnAt} onChange={(event) => setWarnAt(event.target.value)} onKeyDown={keys} inputMode="numeric" />
                ) : (
                    <span className="mono" style={{ fontSize: 13 }}>{warnAt}</span>
                )}
            </div>
            </Fields>
            <div className="kv">
                <span><Tlt id="billing.budget.spent" /></span>
                <span style={{ display: "flex", gap: 10, alignItems: "center" }}>
                    <span className="mono" style={{ fontSize: 12 }}>{formatCents(ai.spentCents)} / {dollars(ai.capCents)}</span>
                    <span className="bar" style={{ width: 80 }}><i className={spent >= ai.warnAtPct ? "hot" : ""} style={{ width: `${spent}%` }} /></span>
                </span>
            </div>
        </section>
    );
}
