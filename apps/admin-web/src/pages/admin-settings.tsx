import { getAPI } from "@clairejs/client";
import { getText, Tlt, useLanguage } from "@clairejs/react";
import { useEffect, useState } from "react";

import { AdminApi, type AdminSettings, formatCents, type UpdateAdminSettingsBody } from "common";

import { PanelEdit } from "../components/admin-ui";
import { notify } from "../helpers/notify";

import "./admin-settings.css";

type Key = keyof UpdateAdminSettingsBody;
type Kind = "money" | "text" | "wide" | "int" | "tokens" | "day";

const PANELS: { key: string; foot?: string; fields: { key: Key; id: string; kind: Kind }[] }[] = [
    {
        key: "pricing",
        foot: "admin.settings.pricing.foot",
        fields: [
            { key: "PRICE_PER_MEMBER_CENTS", id: "p1", kind: "money" },
            { key: "PRICE_PER_COMPUTER_CENTS", id: "p2", kind: "money" },
            { key: "PRORATION", id: "p3", kind: "wide" },
        ],
    },
    {
        key: "billing",
        fields: [
            { key: "BILLING_PROVIDER", id: "b1", kind: "text" },
            { key: "BILLING_ACCOUNT", id: "b2", kind: "wide" },
            { key: "BILLING_EMAIL", id: "b3", kind: "wide" },
            { key: "CURRENCY", id: "b4", kind: "text" },
            { key: "INVOICE_DAY", id: "b5", kind: "day" },
        ],
    },
    {
        key: "rate",
        foot: "admin.settings.rate.foot",
        fields: [
            { key: "RATE_REQUESTS_PER_MIN_PER_AGENT", id: "r1", kind: "int" },
            { key: "RATE_TOKENS_PER_MIN_PER_TENANT", id: "r2", kind: "tokens" },
            { key: "RATE_CONCURRENT_TASKS_PER_AGENT", id: "r3", kind: "int" },
            { key: "RATE_RELAY_MESSAGES_PER_MIN_PER_TENANT", id: "r4", kind: "int" },
        ],
    },
    {
        key: "limits",
        foot: "admin.settings.limits.foot",
        fields: [
            { key: "MAX_AGENTS_PER_TENANT", id: "t1", kind: "int" },
            { key: "MAX_COMPUTERS_PER_TENANT", id: "t2", kind: "int" },
        ],
    },
];

//-- 400000 ⇄ "400k"; input takes "400k", "1.5m" or a plain number
const formatTokens = (value: number) =>
    value >= 1000000 && value % 100000 === 0 ? `${value / 1000000}m` : value >= 1000 && value % 1000 === 0 ? `${value / 1000}k` : String(value);

const parseTokens = (raw: string) => {
    const match = /^(\d+(?:\.\d+)?)\s*([km])?$/i.exec(raw.replace(/[,_\s]/g, ""));
    if (!match) return NaN;
    const value = Number(match[1]) * (match[2]?.toLowerCase() === "m" ? 1000000 : match[2] ? 1000 : 1);
    return Number.isInteger(value) ? value : NaN;
};

const parseMoney = (raw: string) => {
    const cleaned = raw.replace(/[$,\s]/g, "");
    return /^\d+(\.\d{1,2})?$/.test(cleaned) ? Math.round(Number(cleaned) * 100) : NaN;
};

const ordinal = (day: number) => {
    const tens = day % 100;
    const suffix = tens >= 11 && tens <= 13 ? "th" : ["th", "st", "nd", "rd"][day % 10] || "th";
    return `${day}${suffix}`;
};

export default function AdminSettingsPage() {
    const [language] = useLanguage();
    const [settings, setSettings] = useState<AdminSettings>();
    const [editing, setEditing] = useState("");
    const [draft, setDraft] = useState<Partial<Record<Key, string>>>({});
    const [busy, setBusy] = useState(false);

    useEffect(() => {
        (async () => setSettings(await getAPI(AdminApi).getSettings()))();
    }, []);

    if (!settings) {
        return <div className="pg-admin-settings af-page" />;
    }

    const display = (key: Key, kind: Kind): string => {
        const value = settings[key];
        if (typeof value === "string") return value;
        if (kind === "money") return formatCents(value);
        if (kind === "tokens") return formatTokens(value);
        if (kind === "day") return getText(<Tlt id="admin.settings.invoiceDayValue" data={{ day: language === "en" ? ordinal(value) : String(value) }} />);
        return String(value);
    };

    const start = (panel: (typeof PANELS)[number]) => {
        setDraft(
            Object.fromEntries(
                panel.fields.map(({ key, kind }) => {
                    const value = settings[key];
                    return [key, kind === "money" || kind === "tokens" ? display(key, kind) : String(value)];
                }),
            ),
        );
        setEditing(panel.key);
    };

    const save = async (panel: (typeof PANELS)[number]) => {
        const body: Record<string, string | number> = {};
        for (const { key, kind } of panel.fields) {
            const raw = (draft[key] || "").trim();
            const value = kind === "money" ? parseMoney(raw) : kind === "tokens" ? parseTokens(raw) : kind === "int" || kind === "day" ? Number(raw) : raw;
            const invalid =
                typeof value === "number" &&
                (!raw || !Number.isInteger(value) || value < (kind === "money" ? 0 : 1) || (kind === "day" && value > 28));
            if (invalid) {
                notify({ message: getText(<Tlt id="admin.settings.invalid" data={{ name: getText(<Tlt id={`admin.settings.${key}`} />) }} />), kind: "error" });
                return;
            }
            body[key] = value;
        }
        setBusy(true);
        try {
            const updated = await getAPI(AdminApi).updateSettings(body as UpdateAdminSettingsBody);
            if (updated) {
                setSettings(updated);
                setEditing("");
            }
        } finally {
            setBusy(false);
        }
    };

    return (
        <div className="pg-admin-settings af-page">
            <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
                <span className="lbl"><Tlt id="admin.label" /></span>
                <h1 className="mono" style={{ margin: 0, fontSize: 26, lineHeight: "32px", fontWeight: 500, letterSpacing: "-0.01em" }}><Tlt id="admin.settings.title" /></h1>
                <p style={{ margin: 0, color: "var(--ink-muted)", maxWidth: 680 }}><Tlt id="admin.settings.body" /></p>
            </div>

            <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(360px, 1fr))", gap: 20, alignItems: "stretch" }}>
                {PANELS.map((panel) => {
                    const open = editing === panel.key;
                    return (
                        <section key={panel.key} className="panel" aria-labelledby={`${panel.key}-h`}>
                            <div className="ph">
                                <h2 id={`${panel.key}-h`} className="lbl" style={{ margin: 0 }}><Tlt id={`admin.settings.${panel.key}`} /></h2>
                                <PanelEdit editing={open} busy={busy} onEdit={() => start(panel)} onCancel={() => setEditing("")} onSave={() => save(panel)} />
                            </div>
                            {panel.fields.map(({ key, id, kind }) => (
                                <div key={key} className="kv">
                                    <label htmlFor={id}><Tlt id={`admin.settings.${key}`} /></label>
                                    {!open ? (
                                        <span className="val">{display(key, kind) || <span className="meta">—</span>}</span>
                                    ) : (
                                        <input
                                            className={`in ${kind === "wide" ? "w" : ""}`}
                                            id={id}
                                            value={draft[key] ?? ""}
                                            inputMode={kind === "int" || kind === "day" ? "numeric" : undefined}
                                            onChange={(event) => setDraft({ ...draft, [key]: event.target.value })}
                                            onKeyDown={(event) => event.key === "Enter" && save(panel)}
                                        />
                                    )}
                                </div>
                            ))}
                            {panel.key === "limits" && (
                                <div className="kv">
                                    <span><Tlt id="admin.settings.SECRETARIES_PER_TENANT" /></span>
                                    <span className="val">{settings.SECRETARIES_PER_TENANT} <span className="meta"><Tlt id="admin.settings.fixed" /></span></span>
                                </div>
                            )}
                            {panel.foot && <span className="meta"><Tlt id={panel.foot} /></span>}
                        </section>
                    );
                })}
            </div>
        </div>
    );
}
