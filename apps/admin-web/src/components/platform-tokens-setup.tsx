import { getAPI } from "@clairejs/client";
import { getText, Tlt } from "@clairejs/react";
import { useEffect, useState } from "react";
import { Fields } from "ui";

import { AdminPlatformTokensApi, MARKUP_PROVIDERS, type MarkupProvider, MAX_MANA_MARKUP_PCT, PlatformModelKind, type PlatformTokensSettings } from "common";

import { notify } from "../helpers/notify";
import { PanelEdit } from "./admin-ui";

const small = { height: 28, padding: "0 8px", fontSize: 12 } as const;
const FIELD = { ANTHROPIC: "anthropicPct", OPENAI: "openaiPct", GEMINI: "geminiPct" } as const satisfies Record<MarkupProvider, keyof PlatformTokensSettings>;

//-- a whole percent from 0 to the max, or "" (no override)
const parsePct = (raw: string) => {
    const cleaned = raw.replace(/[%\s]/g, "");
    if (!cleaned) return undefined;
    return /^\d+$/.test(cleaned) && Number(cleaned) <= MAX_MANA_MARKUP_PCT ? Number(cleaned) : NaN;
};

//-- System settings, Platform tokens tab (docs/platform-tokens-billing-plan.md §4.3): the markup on model calls, written
//-- to the platform LiteLLM's cost margin, and the catalog of models companies may allow.
export function PlatformTokensSetup() {
    const [settings, setSettings] = useState<PlatformTokensSettings>();
    const [editing, setEditing] = useState(false);
    const [busy, setBusy] = useState(false);
    const [adding, setAdding] = useState(false);
    const [removing, setRemoving] = useState<string>();
    const [draft, setDraft] = useState<Record<string, string>>({});
    const [model, setModel] = useState("");
    const [kind, setKind] = useState(PlatformModelKind.CHAT);

    useEffect(() => {
        (async () => setSettings(await getAPI(AdminPlatformTokensApi).get()))();
    }, []);

    if (!settings) return null;

    const start = () => {
        setDraft({
            default: String(settings.defaultPct),
            ...Object.fromEntries(MARKUP_PROVIDERS.map((provider) => [provider, settings[FIELD[provider]] === undefined ? "" : String(settings[FIELD[provider]])])),
        });
        setEditing(true);
    };

    const save = async () => {
        if (busy) return;
        const defaultPct = parsePct(draft.default || "");
        const overrides = Object.fromEntries(MARKUP_PROVIDERS.map((provider) => [FIELD[provider], parsePct(draft[provider] || "")]));
        if (defaultPct === undefined || Number.isNaN(defaultPct) || Object.values(overrides).some((pct) => Number.isNaN(pct))) {
            notify({ message: getText(<Tlt id="admin.platformTokens.invalid" data={{ max: String(MAX_MANA_MARKUP_PCT) }} />), kind: "error" });
            return;
        }
        setBusy(true);
        try {
            const saved = await getAPI(AdminPlatformTokensApi).saveMarkup({ defaultPct, ...overrides });
            if (saved) {
                setSettings(saved);
                setEditing(false);
                notify({ message: getText(<Tlt id="admin.platformTokens.saved" />), kind: "ok" });
            }
        } finally {
            setBusy(false);
        }
    };

    const add = async () => {
        if (!model.trim() || adding) return;
        setAdding(true);
        try {
            const saved = await getAPI(AdminPlatformTokensApi).addModel({ model: model.trim(), kind });
            if (saved) {
                setSettings(saved);
                setModel("");
            }
        } finally {
            setAdding(false);
        }
    };

    const remove = async (name: string) => {
        if (removing) return;
        setRemoving(name);
        try {
            const saved = await getAPI(AdminPlatformTokensApi).removeModel(name);
            saved && setSettings(saved);
        } finally {
            setRemoving(undefined);
        }
    };

    const pct = (value?: number) => (value === undefined ? <span className="meta"><Tlt id="admin.platformTokens.useDefault" data={{ pct: String(settings.defaultPct) }} /></span> : `${value}%`);

    return (
        <>
            <div className="grp">
                <div className="ph">
                    <h2 id="platformTokens-h0" className="lbl" style={{ margin: 0 }}><Tlt id="admin.platformTokens.markup" /></h2>
                    <div style={{ display: "flex", gap: 10, alignItems: "center" }}>
                        {settings.configured && (
                            <span className={`b ${settings.inSync ? "ok" : "act"}`}>
                                <span className="d" />
                                <Tlt id={settings.inSync ? "admin.platformTokens.inSync" : "admin.platformTokens.outOfSync"} />
                            </span>
                        )}
                        {settings.configured && <PanelEdit editing={editing} busy={busy} onEdit={start} onCancel={() => setEditing(false)} onSave={save} />}
                    </div>
                </div>
                {!settings.configured && <span className="meta"><Tlt id="admin.platformTokens.notConfigured" /></span>}
                <Fields busy={busy}>
                <div>
                    <div className="kv">
                        <label htmlFor="pt-default"><Tlt id="admin.platformTokens.default" /></label>
                        {editing ? (
                            <input className="in" id="pt-default" inputMode="numeric" value={draft.default ?? ""} onChange={(event) => setDraft({ ...draft, default: event.target.value })} onKeyDown={(event) => event.key === "Enter" && save()} />
                        ) : (
                            <span className="val">{settings.defaultPct}%</span>
                        )}
                    </div>
                    {MARKUP_PROVIDERS.map((provider) => (
                        <div key={provider} className="kv">
                            <label htmlFor={`pt-${provider}`}><Tlt id={`admin.platformTokens.provider.${provider}`} /></label>
                            {editing ? (
                                <input
                                    className="in"
                                    id={`pt-${provider}`}
                                    inputMode="numeric"
                                    placeholder={`${draft.default || settings.defaultPct}`}
                                    value={draft[provider] ?? ""}
                                    onChange={(event) => setDraft({ ...draft, [provider]: event.target.value })}
                                    onKeyDown={(event) => event.key === "Enter" && save()}
                                />
                            ) : (
                                <span className="val">{pct(settings[FIELD[provider]])}</span>
                            )}
                        </div>
                    ))}
                </div>
                </Fields>
                <span className="meta"><Tlt id="admin.platformTokens.foot" /></span>
            </div>

            <div className="grp">
                <div className="ph">
                    <h2 className="lbl" style={{ margin: 0 }}><Tlt id="admin.platformTokens.catalog" /></h2>
                </div>
                <div>
                    {settings.catalog.map((item) => (
                        <div key={item.model} className="kv">
                            <span className="val">{item.model}</span>
                            <span style={{ display: "flex", gap: 10, alignItems: "center" }}>
                                <span className="meta"><Tlt id={`admin.platformTokens.kind.${item.kind}`} /></span>
                                <button className="btn danger" type="button" style={small} disabled={!!removing} aria-busy={removing === item.model} onClick={() => void remove(item.model)} aria-label={getText(<Tlt id="admin.platformTokens.remove" data={{ model: item.model }} />)}>
                                    <Tlt id="admin.platformTokens.removeShort" />
                                </button>
                            </span>
                        </div>
                    ))}
                </div>
                {settings.configured && (
                    <form
                        style={{ display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap" }}
                        onSubmit={(event) => {
                            event.preventDefault();
                            void add();
                        }}>
                        <Fields busy={adding}>
                        <input className="in w" aria-label={getText(<Tlt id="admin.platformTokens.modelName" />)} placeholder={getText(<Tlt id="admin.platformTokens.modelName" />)} value={model} onChange={(event) => setModel(event.target.value)} />
                        <select className="in" aria-label={getText(<Tlt id="admin.platformTokens.kindLabel" />)} value={kind} onChange={(event) => setKind(event.target.value as PlatformModelKind)} style={{ width: 140, textAlign: "left" }}>
                            {Object.values(PlatformModelKind).map((option) => (
                                <option key={option} value={option}>{getText(<Tlt id={`admin.platformTokens.kind.${option}`} />)}</option>
                            ))}
                        </select>
                        <button className="btn secondary" type="submit" style={small} disabled={!model.trim() || adding} aria-busy={adding}><Tlt id="admin.platformTokens.add" /></button>
                        </Fields>
                    </form>
                )}
                <span className="meta"><Tlt id="admin.platformTokens.catalogFoot" /></span>
            </div>

            {!!settings.changes.length && (
                <div className="grp">
                    <div className="ph">
                        <h2 className="lbl" style={{ margin: 0 }}><Tlt id="admin.platformTokens.changes" /></h2>
                    </div>
                    <div>
                        {settings.changes.map((change) => (
                            <div key={`${change.at}-${change.provider || "default"}`} className="kv">
                                <span>
                                    <Tlt id={change.provider ? `admin.platformTokens.provider.${change.provider}` : "admin.platformTokens.default"} />
                                    {": "}
                                    {change.beforePct === undefined ? "—" : `${change.beforePct}%`} → {change.afterPct === undefined ? "—" : `${change.afterPct}%`}
                                </span>
                                <span className="meta">{change.adminEmail} · {new Date(change.at).toLocaleString()}</span>
                            </div>
                        ))}
                    </div>
                </div>
            )}
        </>
    );
}
