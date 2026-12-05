import { getAPI } from "@clairejs/client";
import { getText, Tlt } from "@clairejs/react";
import { useState } from "react";
import { Icon } from "ui";

import { AiProviderStatus, AiProviderType, CompanySettingsApi, formatCents, formatDate, percentOf, type SettingsAi, type SettingsAiProvider } from "common";

import { notify } from "../helpers/notify";
import { ConfirmDialog } from "./projects-dialogs";
import { KeyDialog } from "./settings-key-dialog";

//-- always listed; the LiteLLM proxy only once added
const LISTED = [AiProviderType.ANTHROPIC, AiProviderType.OPENAI, AiProviderType.GEMINI];
const ALL = [...LISTED, AiProviderType.LITELLM];

const STATUS_BADGE: Record<AiProviderStatus, string> = {
    [AiProviderStatus.VALID]: "okb",
    [AiProviderStatus.INVALID]: "off",
    [AiProviderStatus.OFF]: "idle",
};

const ICON: Record<AiProviderType, string> = {
    [AiProviderType.ANTHROPIC]: "A",
    [AiProviderType.OPENAI]: "O",
    [AiProviderType.GEMINI]: "G",
    [AiProviderType.LITELLM]: "L",
    [AiProviderType.PLATFORM]: "◆",
};

//-- $300 for whole dollars, $42.10 otherwise
const dollars = (cents: number) => (cents % 100 ? formatCents(cents) : `$${cents / 100}`);

//-- "$300", "300", "42.10" → cents; "80%" → 80
const parseAmount = (value: string) => {
    const number = Number(value.replace(/[$,%\s]/g, ""));
    return value.trim() && Number.isFinite(number) && number >= 0 ? number : undefined;
};

interface Dialog {
    types: AiProviderType[];
    existing?: SettingsAiProvider;
}

function ModelChips({ provider, onSaved }: { provider: SettingsAiProvider; onSaved: (ai: SettingsAi) => void }) {
    const [editing, setEditing] = useState(false);
    const [models, setModels] = useState(provider.models);
    const [draft, setDraft] = useState("");
    const [saving, setSaving] = useState(false);

    const add = () => {
        const model = draft.trim();
        model && !models.includes(model) && setModels([...models, model]);
        setDraft("");
    };

    const save = async () => {
        setSaving(true);
        try {
            const pending = draft.trim();
            const next = pending && !models.includes(pending) ? [...models, pending] : models;
            const ai = await getAPI(CompanySettingsApi).saveProvider(provider.type, { models: next });
            if (ai) {
                notify({ message: getText(<Tlt id="settings.ai.modelsSaved" />), kind: "ok" });
                setDraft("");
                setEditing(false);
                onSaved(ai);
            }
        } finally {
            setSaving(false);
        }
    };

    return (
        <div style={{ display: "flex", flexDirection: "column", gap: 10, borderTop: "1px solid var(--line-100)", paddingTop: 12 }}>
            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 8 }}>
                <span className="meta"><Tlt id="settings.ai.allowed" /></span>
                {editing ? (
                    <div style={{ display: "flex", gap: 8 }}>
                        <button className="btn ghost sm" type="button" onClick={() => setEditing(false)}><Tlt id="settings.ai.cancel" /></button>
                        <button className="btn secondary sm" type="button" disabled={saving} onClick={save}><Tlt id="settings.ai.save" /></button>
                    </div>
                ) : (
                    <button
                        className="btn ghost sm"
                        type="button"
                        onClick={() => {
                            setModels(provider.models);
                            setEditing(true);
                        }}>
                        <Tlt id="settings.ai.editModels" />
                    </button>
                )}
            </div>
            {editing ? (
                <div style={{ display: "flex", gap: 6, flexWrap: "wrap", alignItems: "center" }}>
                    {models.map((model) => (
                        <span key={model} className="mchip">
                            {model}
                            <button
                                type="button"
                                className="x"
                                aria-label={getText(<Tlt id="settings.ai.removeModel" data={{ model }} />)}
                                onClick={() => setModels(models.filter((other) => other !== model))}>
                                <Icon name="close" size={12} />
                            </button>
                        </span>
                    ))}
                    <label htmlFor={`mi-${provider.type}`} className="sr-only"><Tlt id="settings.ai.modelId" /></label>
                    <input
                        className="in"
                        id={`mi-${provider.type}`}
                        value={draft}
                        autoFocus
                        onChange={(event) => setDraft(event.target.value)}
                        onKeyDown={(event) => {
                            if (event.key === "Enter") {
                                event.preventDefault();
                                add();
                            }
                        }}
                        placeholder={getText(<Tlt id="settings.ai.modelPlaceholder" />)}
                        spellCheck={false}
                        style={{ height: 30, width: 220, fontSize: 12 }}
                    />
                </div>
            ) : (
                <div style={{ display: "flex", gap: 6, flexWrap: "wrap", alignItems: "center" }}>
                    {provider.models.map((model) => <span key={model} className="mchip">{model}</span>)}
                    {!provider.models.length && <span className="mchip offm"><Tlt id="settings.ai.noModels" /></span>}
                </div>
            )}
        </div>
    );
}

function ProviderCard({ type, provider, onEdit, onSaved }: { type: AiProviderType; provider?: SettingsAiProvider; onEdit: () => void; onSaved: (ai: SettingsAi) => void }) {
    const [confirming, setConfirming] = useState(false);
    const name = getText(<Tlt id={`settings.ai.provider.${type}`} />);
    const status = provider?.status ?? AiProviderStatus.OFF;

    const remove = async () => {
        const ai = await getAPI(CompanySettingsApi).removeProvider(type);
        if (ai) {
            notify({ message: getText(<Tlt id="settings.ai.removed" data={{ name }} />), kind: "ok" });
            setConfirming(false);
            onSaved(ai);
        }
    };

    const meta = !provider ? (
        <Tlt id="settings.ai.noKey" />
    ) : provider.baseUrl ? (
        <Tlt id="settings.ai.proxyMeta" data={{ url: provider.keyMask ? `${provider.baseUrl} · ${provider.keyMask}` : provider.baseUrl, date: formatDate(provider.createdAt) }} />
    ) : (
        <Tlt id="settings.ai.keyMeta" data={{ mask: provider.keyMask || "", date: formatDate(provider.createdAt) }} />
    );

    return (
        <div className="prov">
            <div style={{ display: "flex", alignItems: "center", gap: 12, flexWrap: "wrap" }}>
                <span className="ico" aria-hidden="true">{ICON[type]}</span>
                <div style={{ flex: "1 1 200px" }}>
                    <div style={{ fontWeight: 600 }}>{name}</div>
                    <div className="meta">{meta}</div>
                </div>
                <span className={`b ${STATUS_BADGE[status]}`}><span className="d" /><Tlt id={`settings.ai.status.${status}`} /></span>
                {provider ? (
                    <>
                        <button className="btn ghost sm" type="button" onClick={onEdit}>
                            <Tlt id={type === AiProviderType.LITELLM ? "settings.ai.editProxy" : "settings.ai.replaceKey"} />
                        </button>
                        <button className="btn danger sm" type="button" aria-haspopup="dialog" onClick={() => setConfirming(true)}><Tlt id="settings.ai.remove" /></button>
                    </>
                ) : (
                    <button className="btn secondary sm" type="button" onClick={onEdit}><Tlt id="settings.ai.addKey" /></button>
                )}
            </div>
            {provider && <ModelChips key={provider.models.join(",")} provider={provider} onSaved={onSaved} />}
            {confirming && (
                <ConfirmDialog
                    label={<Tlt id="settings.ai.dialog.label" />}
                    title={<Tlt id="settings.ai.removeTitle" data={{ name }} />}
                    body={<Tlt id="settings.ai.removeBody" />}
                    confirm={<Tlt id="settings.ai.remove" />}
                    onConfirm={remove}
                    onClose={() => setConfirming(false)}
                />
            )}
        </div>
    );
}

export function AiSection({ ai, onChange }: { ai: SettingsAi; onChange: (ai: SettingsAi) => void }) {
    const [dialog, setDialog] = useState<Dialog>();
    const [cap, setCap] = useState(dollars(ai.capCents));
    const [agentBudget, setAgentBudget] = useState(dollars(ai.agentBudgetCents));
    const [warnAt, setWarnAt] = useState(`${ai.warnAtPct}%`);
    const [saving, setSaving] = useState(false);

    const byType = (type: AiProviderType) => ai.providers.find((provider) => provider.type === type);
    const shown = ALL.filter((type) => LISTED.includes(type) || byType(type));
    const addable = ALL.filter((type) => !byType(type));

    const saveBudget = async () => {
        const capValue = parseAmount(cap);
        const agentValue = parseAmount(agentBudget);
        const warnValue = parseAmount(warnAt);

        if (capValue === undefined || agentValue === undefined || warnValue === undefined || !Number.isInteger(warnValue) || warnValue < 1 || warnValue > 100) {
            notify({ message: getText(<Tlt id="settings.budget.invalid" />) });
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
                setCap(dollars(saved.capCents));
                setAgentBudget(dollars(saved.agentBudgetCents));
                setWarnAt(`${saved.warnAtPct}%`);
                notify({ message: getText(<Tlt id="settings.budget.saved" />), kind: "ok" });
                onChange(saved);
            }
        } finally {
            setSaving(false);
        }
    };

    return (
        <div style={{ display: "flex", flexDirection: "column", gap: 24 }}>
            <section className="panel" aria-labelledby="ai-h">
                <div className="ph">
                    <div style={{ display: "flex", flexDirection: "column", gap: 4 }}>
                        <h2 id="ai-h" className="mono" style={{ margin: 0, fontSize: 17, lineHeight: "24px", fontWeight: 500 }}><Tlt id="settings.ai.title" /></h2>
                        <p className="help"><Tlt id="settings.ai.help" /></p>
                    </div>
                    <button className="btn secondary sm" type="button" aria-haspopup="dialog" disabled={!addable.length} onClick={() => setDialog({ types: addable })}>
                        <Tlt id="settings.ai.add" />
                    </button>
                </div>
                {shown.map((type) => (
                    <ProviderCard key={type} type={type} provider={byType(type)} onEdit={() => setDialog({ types: [type], existing: byType(type) })} onSaved={onChange} />
                ))}
            </section>

            <section className="panel" aria-labelledby="bu-h">
                <div className="ph">
                    <h2 id="bu-h" className="lbl" style={{ margin: 0 }}><Tlt id="settings.budget.title" /></h2>
                    <button className="btn secondary sm" type="button" disabled={saving} onClick={saveBudget}><Tlt id="settings.budget.save" /></button>
                </div>
                <div className="kv"><label htmlFor="b1"><Tlt id="settings.budget.cap" /></label><input className="num" id="b1" value={cap} onChange={(event) => setCap(event.target.value)} inputMode="decimal" /></div>
                <div className="kv"><label htmlFor="b2"><Tlt id="settings.budget.agent" /></label><input className="num" id="b2" value={agentBudget} onChange={(event) => setAgentBudget(event.target.value)} inputMode="decimal" /></div>
                <div className="kv"><label htmlFor="b3"><Tlt id="settings.budget.warn" /></label><input className="num" id="b3" value={warnAt} onChange={(event) => setWarnAt(event.target.value)} inputMode="numeric" /></div>
                <div className="kv">
                    <span><Tlt id="settings.budget.spent" /></span>
                    <span style={{ display: "flex", gap: 10, alignItems: "center" }}>
                        <span className="mono" style={{ fontSize: 12 }}>{formatCents(ai.spentCents)} / {dollars(ai.capCents)}</span>
                        <span className="bar" style={{ width: 80 }}><i className={percentOf(ai.spentCents, ai.capCents) >= ai.warnAtPct ? "hot" : ""} style={{ width: `${percentOf(ai.spentCents, ai.capCents)}%` }} /></span>
                    </span>
                </div>
            </section>

            {dialog && (
                <KeyDialog
                    types={dialog.types}
                    existing={!!dialog.existing}
                    baseUrl={dialog.existing?.baseUrl}
                    onClose={() => setDialog(undefined)}
                    onSaved={(saved) => {
                        setDialog(undefined);
                        onChange(saved);
                    }}
                />
            )}
        </div>
    );
}
