import { getAPI } from "@clairejs/client";
import { getText, Tlt } from "@clairejs/react";
import { useEffect, useState } from "react";
import { Fields, Icon } from "ui";

import { AI_KEY_PREFIX, aiKeyProblem, AiProviderType, CompanySettingsApi, contentContext, type Envelope, maskAiKey, type SettingsAi } from "common";

import { requestKeySync } from "../helpers/key-sync";
import { sealContent, unlockedTenantId } from "../helpers/keys";
import { proxySuggestions, useLitellmModels } from "../helpers/litellm-probe";
import { notify } from "../helpers/notify";
import { ProxyModels } from "./proxy-models";
import { TagInput } from "./tag-input";

const KEY_PLACEHOLDER: Record<AiProviderType, string> = {
    [AiProviderType.ANTHROPIC]: "sk-ant-…",
    [AiProviderType.OPENAI]: "sk-…",
    [AiProviderType.GEMINI]: "AIza…",
    [AiProviderType.LITELLM]: "sk-…",
    [AiProviderType.PLATFORM]: "",
};

interface Props {
    //-- types the owner may pick (adding); one type = adding or replacing that provider's key
    types: AiProviderType[];
    existing: boolean;
    baseUrl?: string;
    //-- a saved proxy: its sealed key (to list its models) and its allowed models
    secret?: Envelope;
    models?: string[];
    onClose: () => void;
    onSaved: (ai: SettingsAi) => void;
}

export function KeyDialog({ types, existing, baseUrl: initialUrl, secret, models: initialModels, onClose, onSaved }: Props) {
    const [type, setType] = useState(types[0]);
    const [key, setKey] = useState("");
    const [baseUrl, setBaseUrl] = useState(initialUrl || "");
    const [models, setModels] = useState(initialModels || []);
    const [saving, setSaving] = useState(false);
    const name = getText(<Tlt id={`settings.ai.provider.${type}`} />);
    const proxy = type === AiProviderType.LITELLM;
    //-- a proxy is saved with the models agents may use on it
    const ready = proxy ? !!baseUrl.trim() && !!models.length : !!key.trim();
    const { probe, retry } = useLitellmModels({ on: proxy, baseUrl, key, secret });

    useEffect(() => {
        const onKey = (event: KeyboardEvent) => event.key === "Escape" && onClose();
        window.addEventListener("keydown", onKey);
        return () => window.removeEventListener("keydown", onKey);
    }, [onClose]);

    const title =
        types.length > 1
            ? "settings.ai.dialog.add"
            : proxy && existing
              ? "settings.ai.dialog.editProxy"
              : existing
                ? "settings.ai.dialog.replaceKey"
                : "settings.ai.dialog.addKey";

    const save = async () => {
        if (!ready || saving) return;
        const raw = key.trim();
        const problem = raw ? aiKeyProblem(type, raw) : undefined;
        if (problem) {
            notify({ message: getText(<Tlt id={`settings.ai.dialog.${problem}`} data={{ name, prefix: AI_KEY_PREFIX[type] || "" }} />), kind: "error" });
            return;
        }
        setSaving(true);
        try {
            //-- the key is a secret card: sealed here for the company key, widened to the agents by key sync; the
            //-- platform keeps the mask only
            const card = raw ? { keyMask: maskAiKey(raw), secret: await sealContent({ key: raw }, contentContext.aiProvider(unlockedTenantId(), type)) } : {};
            const ai = await getAPI(CompanySettingsApi).saveProvider(type, {
                ...card,
                baseUrl: proxy ? baseUrl.trim() : undefined,
                models: proxy ? models : undefined,
            });
            if (ai) {
                requestKeySync();
                notify({ message: getText(<Tlt id="settings.ai.saved" data={{ name }} />), kind: "ok" });
                onSaved(ai);
            }
        } finally {
            setSaving(false);
        }
    };

    return (
        <div className="overlay" onClick={(event) => event.target === event.currentTarget && onClose()}>
            <section role="dialog" aria-modal="true" aria-labelledby="kd-h" className="dialog">
                <div style={{ display: "flex", justifyContent: "space-between", alignItems: "flex-start", gap: 12 }}>
                    <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
                        <span className="lbl"><Tlt id="settings.ai.dialog.label" /></span>
                        <h2 id="kd-h" className="mono" style={{ margin: 0, fontSize: 20, lineHeight: "28px", fontWeight: 500 }}><Tlt id={title} data={{ name }} /></h2>
                        <p className="help"><Tlt id="settings.ai.dialog.help" /></p>
                    </div>
                    <button className="btn ghost" type="button" aria-label={getText(<Tlt id="settings.ai.dialog.close" />)} onClick={onClose} style={{ width: 32, padding: 0 }}>
                        <Icon name="close" size={16} />
                    </button>
                </div>
                <form
                    style={{ display: "flex", flexDirection: "column", gap: 18 }}
                    onSubmit={(event) => {
                        event.preventDefault();
                        save();
                    }}>
                    <Fields busy={saving}>
                    {types.length > 1 && (
                        <div role="radiogroup" aria-label={getText(<Tlt id="settings.ai.dialog.type" />)} style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
                            {types.map((option) => (
                                <button key={option} className={`chip ${option === type ? "on" : ""}`} type="button" role="radio" aria-checked={option === type} onClick={() => setType(option)}>
                                    <Tlt id={`settings.ai.provider.${option}`} />
                                </button>
                            ))}
                        </div>
                    )}
                    {proxy && (
                        <div className="f">
                            <label className="lbl" htmlFor="kd-url"><Tlt id="settings.ai.dialog.url" /></label>
                            <input className="in" id="kd-url" value={baseUrl} onChange={(event) => setBaseUrl(event.target.value)} placeholder="https://litellm.yourcompany.com" autoComplete="off" spellCheck={false} />
                        </div>
                    )}
                    <div className="f">
                        <label className="lbl" htmlFor="kd-key"><Tlt id={proxy ? "settings.ai.dialog.keyOptional" : "settings.ai.dialog.key"} /></label>
                        <input className="in" id="kd-key" type="password" value={key} onChange={(event) => setKey(event.target.value)} placeholder={KEY_PLACEHOLDER[type]} autoComplete="off" autoFocus={!proxy} spellCheck={false} />
                    </div>
                    {proxy && (
                        <div className="f">
                            <label className="lbl" htmlFor="kd-models"><Tlt id="settings.ai.dialog.models" /></label>
                            <TagInput className="in" id="kd-models" values={models} onChange={setModels} placeholder={getText(<Tlt id="settings.ai.modelPlaceholder" />)} describedBy="kd-models-h" suggestions={proxySuggestions(probe, getText(<Tlt id="settings.ai.probe.embedding" />))} />
                            <div id="kd-models-h">
                                <ProxyModels probe={probe} retry={retry} />
                            </div>
                        </div>
                    )}
                    </Fields>
                    <div style={{ display: "flex", justifyContent: "flex-end", gap: 8 }}>
                        <button className="btn ghost" type="button" onClick={onClose}><Tlt id="settings.ai.cancel" /></button>
                        <button className="btn primary" type="submit" disabled={!ready || saving} aria-busy={saving}><Tlt id={proxy ? "settings.ai.save" : "settings.ai.dialog.save"} /></button>
                    </div>
                </form>
            </section>
        </div>
    );
}
