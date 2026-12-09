import { getAPI } from "@clairejs/client";
import { getText, Tlt, useLanguage } from "@clairejs/react";
import { useNavigator } from "@clairejs/react-web";
import { useEffect, useState } from "react";
import { Fields } from "ui";

import { AdminApi, type AdminSettings, formatCents, type UpdateAdminSettingsBody } from "common";

import { PanelEdit } from "../components/admin-ui";
import { BillingSetup } from "../components/billing-setup";
import { PlatformTokensSetup } from "../components/platform-tokens-setup";
import { notify } from "../helpers/notify";
import { Loading } from "../components/loading";

import "./admin-settings.css";

type Key = keyof UpdateAdminSettingsBody;
type Kind = "money" | "text" | "wide" | "int" | "tokens" | "day" | "ratio" | "percent" | "mb";

type Field = { key: Key; id: string; kind: Kind };
type Group = { title: string; foot?: string[]; fields: Field[]; secretaries?: boolean };

//-- one tab per area, each edited as a whole; a tab's first group title sits in its header next to Edit
const TABS: { key: "limits" | "pricing" | "billing" | "platformTokens"; groups: Group[] }[] = [
    {
        key: "limits",
        groups: [
            {
                title: "admin.settings.limits",
                foot: ["admin.settings.limits.foot"],
                secretaries: true,
                fields: [
                    { key: "MAX_AGENTS_PER_TENANT", id: "t1", kind: "int" },
                    { key: "MAX_COMPUTERS_PER_TENANT", id: "t2", kind: "int" },
                ],
            },
            {
                title: "admin.settings.rate",
                foot: ["admin.settings.rate.foot"],
                fields: [
                    { key: "RATE_REQUESTS_PER_MIN_PER_AGENT", id: "r1", kind: "int" },
                    { key: "RATE_TOKENS_PER_MIN_PER_TENANT", id: "r2", kind: "tokens" },
                    { key: "RATE_CONCURRENT_TASKS_PER_AGENT", id: "r3", kind: "int" },
                    { key: "RATE_RELAY_MESSAGES_PER_MIN_PER_TENANT", id: "r4", kind: "int" },
                ],
            },
            {
                title: "admin.settings.knowledgeFiles",
                foot: ["admin.settings.knowledgeFiles.foot"],
                fields: [
                    { key: "KNOWLEDGE_PDF_MAX_BYTES", id: "k1", kind: "mb" },
                    { key: "KNOWLEDGE_IMAGE_MAX_BYTES", id: "k2", kind: "mb" },
                    { key: "KNOWLEDGE_TEXT_MAX_BYTES", id: "k3", kind: "mb" },
                    { key: "KNOWLEDGE_XLSX_MAX_BYTES", id: "k4", kind: "mb" },
                    { key: "KNOWLEDGE_XLSX_MAX_ROWS", id: "k5", kind: "int" },
                    { key: "KNOWLEDGE_XLSX_MAX_COLUMNS", id: "k6", kind: "int" },
                ],
            },
        ],
    },
    {
        key: "pricing",
        groups: [
            {
                title: "admin.settings.pricing",
                //-- proration is a fixed rule of the billing calculation, not a setting
                foot: ["admin.settings.pricing.proration", "admin.settings.pricing.foot"],
                fields: [
                    { key: "PRICE_PER_MEMBER_CENTS", id: "p1", kind: "money" },
                    { key: "PRICE_PER_COMPUTER_CENTS", id: "p2", kind: "money" },
                    { key: "QUOTE_CURRENCY", id: "p3", kind: "text" },
                    { key: "QUOTE_RATIO", id: "p4", kind: "ratio" },
                ],
            },
        ],
    },
    {
        key: "billing",
        groups: [
            //-- the receiving bank account and the e-invoice provider account follow (BillingSetup)
            {
                title: "admin.settings.invoicing",
                fields: [
                    { key: "BILLING_EMAIL", id: "b3", kind: "wide" },
                    { key: "INVOICE_DAY", id: "b5", kind: "day" },
                    { key: "VAT_RATE", id: "b6", kind: "percent" },
                    { key: "INVOICE_BUYER_NAME", id: "b7", kind: "wide" },
                    { key: "INVOICE_BILL_LINE", id: "b8", kind: "wide" },
                    { key: "INVOICE_MANA_LINE", id: "b9", kind: "wide" },
                ],
                foot: ["admin.settings.invoicing.foot"],
            },
        ],
    },
    //-- the markup and the catalog (PlatformTokensSetup)
    { key: "platformTokens", groups: [] },
];

type Tab = (typeof TABS)[number];
const fieldsOf = (tab: Tab) => tab.groups.flatMap((group) => group.fields);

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

//-- bytes ⇄ megabytes: "5", "2.5" or "5 MB", at most 1 decimal
const MB = 1024 * 1024;
const formatMb = (bytes: number) => `${Math.round((bytes / MB) * 10) / 10} MB`;
const parseMb = (raw: string) => {
    const cleaned = raw.replace(/\s*mb$/i, "").trim();
    return /^\d+(\.\d)?$/.test(cleaned) ? Math.round(Number(cleaned) * MB) : NaN;
};

//-- "10", "8.5" or "10%": 0 to 100, at most 2 decimals
const parsePercent = (raw: string) => {
    const cleaned = raw.replace(/[%\s]/g, "");
    return /^\d+(\.\d{1,2})?$/.test(cleaned) ? Number(cleaned) : NaN;
};

const ordinal = (day: number) => {
    const tens = day % 100;
    const suffix = tens >= 11 && tens <= 13 ? "th" : ["th", "st", "nd", "rd"][day % 10] || "th";
    return `${day}${suffix}`;
};

export default function AdminSettingsPage() {
    const [language] = useLanguage();
    const navigator = useNavigator();
    const tab = TABS.find((item) => item.key === navigator.getQueries().tab) || TABS[0];
    const [settings, setSettings] = useState<AdminSettings>();
    const [editing, setEditing] = useState(false);
    const [draft, setDraft] = useState<Partial<Record<Key, string>>>({});
    const [busy, setBusy] = useState(false);

    useEffect(() => {
        (async () => setSettings(await getAPI(AdminApi).getSettings()))();
    }, []);

    if (!settings) {
        return <div className="pg-admin-settings af-page"><Loading page /></div>;
    }

    const display = (key: Key, kind: Kind): string => {
        const value = settings[key];
        //-- missing from a backend older than the web app: shown as "—"
        if (value === undefined || value === null) return "";
        if (typeof value === "string") return value;
        if (kind === "money") return formatCents(value);
        if (kind === "tokens") return formatTokens(value);
        //-- e.g. "1 USD = 26,000 VND"; a whole number, so "." and "," are both thousands separators when parsed
        if (kind === "ratio") return getText(<Tlt id="admin.settings.quoteRatioValue" data={{ ratio: value.toLocaleString(language === "vi" ? "vi-VN" : "en-US"), currency: settings.QUOTE_CURRENCY }} />);
        if (kind === "percent") return `${value}%`;
        if (kind === "mb") return formatMb(value);
        if (kind === "day") return getText(<Tlt id="admin.settings.invoiceDayValue" data={{ day: language === "en" ? ordinal(value) : String(value) }} />);
        return String(value);
    };

    const start = () => {
        setDraft(
            Object.fromEntries(
                fieldsOf(tab).map(({ key, kind }) => {
                    const value = settings[key];
                    return [key, kind === "money" || kind === "tokens" || kind === "mb" ? display(key, kind) : String(value ?? "")];
                }),
            ),
        );
        setEditing(true);
    };

    const save = async () => {
        if (busy) return;
        const body: Record<string, string | number> = {};
        for (const { key, kind } of fieldsOf(tab)) {
            const raw = (draft[key] || "").trim();
            const value = kind === "money" ? parseMoney(raw) : kind === "tokens" ? parseTokens(raw) : kind === "int" || kind === "day" ? Number(raw) : kind === "ratio" ? Number(raw.replace(/[.,_\s]/g, "")) : kind === "percent" ? parsePercent(raw) : kind === "mb" ? parseMb(raw) : raw;
            const invalid =
                typeof value === "number" &&
                (!raw ||
                    Number.isNaN(value) ||
                    (kind !== "percent" && !Number.isInteger(value)) ||
                    value < (kind === "money" || kind === "percent" ? 0 : 1) ||
                    (kind === "day" && value > 28) ||
                    (kind === "percent" && value > 100));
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
                setEditing(false);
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

            <div role="tablist" aria-label={getText(<Tlt id="admin.settings.title" />)} style={{ display: "flex", borderBottom: "1px solid var(--line-100)", marginBottom: -4 }}>
                {TABS.map((item) => (
                    <button
                        key={item.key}
                        type="button"
                        role="tab"
                        className={`tab ${item.key === tab.key ? "sel" : ""}`}
                        aria-selected={item.key === tab.key}
                        onClick={() => {
                            setEditing(false);
                            navigator.navigate(`/settings?tab=${item.key}`, { replace: true });
                        }}>
                        <Tlt id={`admin.settings.tab.${item.key}`} />
                    </button>
                ))}
            </div>

            <section className="panel" role="tabpanel" aria-labelledby={`${tab.key}-h0`} style={{ maxWidth: 720 }}>
                {tab.groups.map((group, index) => (
                    <div key={group.title} className="grp">
                        <div className="ph">
                            <h2 id={`${tab.key}-h${index}`} className="lbl" style={{ margin: 0 }}><Tlt id={group.title} /></h2>
                            {index === 0 && <PanelEdit editing={editing} busy={busy} onEdit={start} onCancel={() => setEditing(false)} onSave={save} />}
                        </div>
                        <Fields busy={busy}>
                        <div>
                            {group.fields.map(({ key, id, kind }) => (
                                <div key={key} className="kv">
                                    <label htmlFor={id}><Tlt id={`admin.settings.${key}`} /></label>
                                    {!editing ? (
                                        <span className="val">{display(key, kind) || <span className="meta">—</span>}</span>
                                    ) : (
                                        <input
                                            className={`in ${kind === "wide" ? "w" : ""}`}
                                            id={id}
                                            value={draft[key] ?? ""}
                                            inputMode={kind === "int" || kind === "day" || kind === "ratio" ? "numeric" : kind === "percent" || kind === "mb" ? "decimal" : undefined}
                                            onChange={(event) => setDraft({ ...draft, [key]: event.target.value })}
                                            onKeyDown={(event) => event.key === "Enter" && save()}
                                        />
                                    )}
                                </div>
                            ))}
                            {group.secretaries && (
                                <div className="kv">
                                    <span><Tlt id="admin.settings.SECRETARIES_PER_TENANT" /></span>
                                    <span className="val">{settings.SECRETARIES_PER_TENANT}</span>
                                </div>
                            )}
                        </div>
                        </Fields>
                        {group.foot?.map((foot) => (
                            <span key={foot} className="meta"><Tlt id={foot} /></span>
                        ))}
                    </div>
                ))}
                {tab.key === "billing" && <BillingSetup />}
                {tab.key === "platformTokens" && <PlatformTokensSetup />}
            </section>
        </div>
    );
}
