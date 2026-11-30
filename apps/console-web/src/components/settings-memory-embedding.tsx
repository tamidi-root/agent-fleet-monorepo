import { getAPI } from "@clairejs/client";
import { getText, Tlt } from "@clairejs/react";
import { useNavigator } from "@clairejs/react-web";
import { useState } from "react";

import {
    AiProviderStatus,
    AiProviderType,
    CompanySettingsApi,
    embedsWith,
    LOCAL_EMBED_MODEL,
    MemoryEmbedSource,
    PROVIDER_EMBED_MODELS,
    type SettingsAi,
    type SettingsMemory,
} from "common";

import { notify } from "../helpers/notify";
import { ConfirmDialog } from "./projects-dialogs";

//-- why "Your AI provider" can't be picked, if it can't
const reasonOf = (ai: SettingsAi) => {
    if (!ai.providers.length) return "noProvider";
    const embedding = ai.providers.filter((provider) => embedsWith(provider.type));
    if (!embedding.length) return "anthropicOnly";
    if (!embedding.some((provider) => provider.status === AiProviderStatus.VALID)) return "invalid";
    return undefined;
};

export function EmbeddingPanel({ memory, ai, onChange }: { memory: SettingsMemory; ai: SettingsAi; onChange: (memory: SettingsMemory) => void }) {
    const navigator = useNavigator();
    const current = memory.embedding;
    const usable = ai.providers.filter((provider) => embedsWith(provider.type) && provider.status === AiProviderStatus.VALID).map((provider) => provider.type);
    const reason = reasonOf(ai);

    const [source, setSource] = useState(current.source);
    const [provider, setProvider] = useState<AiProviderType | undefined>(current.provider && usable.includes(current.provider) ? current.provider : usable[0]);
    const [model, setModel] = useState(current.source === MemoryEmbedSource.PROVIDER ? current.model : "");
    const [dim, setDim] = useState(current.source === MemoryEmbedSource.PROVIDER ? String(current.dim) : "");
    const [confirming, setConfirming] = useState(false);
    const [saving, setSaving] = useState(false);

    const known = provider ? PROVIDER_EMBED_MODELS[provider] : undefined;
    const pickedModel = known ? (known.some((option) => option.model === model) ? model : known[0].model) : model.trim();
    const pickedDim = known ? known.find((option) => option.model === pickedModel)?.dim : Number(dim);

    const unchanged =
        source === current.source &&
        (source === MemoryEmbedSource.LOCAL || (provider === current.provider && pickedModel === current.model && pickedDim === current.dim));
    const incomplete = source === MemoryEmbedSource.PROVIDER && (!provider || !pickedModel || !pickedDim);
    const hasMemory = memory.agents.some((agent) => agent.syncedAt);

    const save = async () => {
        setSaving(true);
        try {
            const saved = await getAPI(CompanySettingsApi).saveEmbedding(
                source === MemoryEmbedSource.LOCAL ? { source } : { source, provider, model: pickedModel, ...(provider === AiProviderType.LITELLM && { dim: pickedDim }) },
            );
            if (saved) {
                notify({ message: getText(<Tlt id="settings.memory.embed.saved" />), kind: "ok" });
                setConfirming(false);
                onChange(saved);
            }
        } finally {
            setSaving(false);
        }
    };

    const options = [
        { id: MemoryEmbedSource.LOCAL, disabled: false },
        { id: MemoryEmbedSource.PROVIDER, disabled: !!reason },
    ];

    return (
        <section className="panel" aria-labelledby="emb-h">
            <div className="ph">
                <div style={{ display: "flex", flexDirection: "column", gap: 4 }}>
                    <h2 id="emb-h" className="mono" style={{ margin: 0, fontSize: 17, lineHeight: "24px", fontWeight: 500 }}><Tlt id="settings.memory.embed.title" /></h2>
                    <p className="help"><Tlt id="settings.memory.embed.help" /></p>
                </div>
                <span className="meta"><Tlt id="settings.memory.embed.current" data={{ model: current.model, dim: String(current.dim) }} /></span>
            </div>

            <div role="radiogroup" aria-label={getText(<Tlt id="settings.memory.embed.title" />)} className="grid2">
                {options.map((option) => (
                    <button key={option.id} type="button" role="radio" aria-checked={source === option.id} className="opt" disabled={option.disabled} onClick={() => setSource(option.id)}>
                        <span className="t"><Tlt id={`settings.memory.embed.${option.id}.title`} /></span>
                        <span className="meta" style={{ whiteSpace: "normal" }}><Tlt id={`settings.memory.embed.${option.id}.line`} data={{ model: LOCAL_EMBED_MODEL.model }} /></span>
                        {option.disabled && reason && <span className="meta" style={{ whiteSpace: "normal", color: "var(--amber)" }}><Tlt id={`settings.memory.embed.reason.${reason}`} /></span>}
                    </button>
                ))}
            </div>
            {reason === "noProvider" && (
                <div>
                    <button className="btn ghost sm" type="button" onClick={() => navigator.navigate({ sec: "ai" }, { mergeQueries: true, replace: true })}><Tlt id="settings.memory.embed.addProvider" /></button>
                </div>
            )}

            {source === MemoryEmbedSource.PROVIDER && !reason && (
                <div className="grid2">
                    <div className="f">
                        <label className="lbl" htmlFor="em-provider"><Tlt id="settings.memory.embed.provider" /></label>
                        <select
                            className="in"
                            id="em-provider"
                            value={provider}
                            onChange={(event) => {
                                setProvider(usable.find((type) => type === event.target.value));
                                setModel("");
                                setDim("");
                            }}>
                            {usable.map((type) => <option key={type} value={type}>{getText(<Tlt id={`settings.ai.provider.${type}`} />)}</option>)}
                        </select>
                    </div>
                    <div className="f">
                        <label className="lbl" htmlFor="em-model"><Tlt id="settings.memory.embed.model" /></label>
                        {known ? (
                            <select className="in" id="em-model" value={pickedModel} onChange={(event) => setModel(event.target.value)}>
                                {known.map((option) => <option key={option.model} value={option.model}>{getText(<Tlt id="settings.memory.embed.modelOption" data={{ model: option.model, dim: String(option.dim) }} />)}</option>)}
                            </select>
                        ) : (
                            <input className="in" id="em-model" value={model} onChange={(event) => setModel(event.target.value)} placeholder="text-embedding-3-small" autoComplete="off" spellCheck={false} />
                        )}
                    </div>
                    {!known && (
                        <div className="f">
                            <label className="lbl" htmlFor="em-dim"><Tlt id="settings.memory.embed.dim" /></label>
                            <input className="in" id="em-dim" value={dim} onChange={(event) => setDim(event.target.value.replace(/\D/g, ""))} inputMode="numeric" placeholder="1536" autoComplete="off" />
                        </div>
                    )}
                </div>
            )}

            <div>
                <button className="btn secondary sm" type="button" disabled={saving || unchanged || incomplete} onClick={() => (hasMemory ? setConfirming(true) : save())}>
                    <Tlt id="settings.memory.embed.save" />
                </button>
            </div>

            {confirming && (
                <ConfirmDialog
                    label={<Tlt id="settings.memory.embed.dialogLabel" />}
                    title={<Tlt id="settings.memory.embed.confirmTitle" />}
                    body={<Tlt id="settings.memory.embed.confirmBody" />}
                    confirm={<Tlt id="settings.memory.embed.confirm" />}
                    onConfirm={save}
                    onClose={() => setConfirming(false)}
                />
            )}
        </section>
    );
}
