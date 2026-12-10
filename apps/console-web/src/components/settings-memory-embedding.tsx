import { getAPI } from "@clairejs/client";
import { getText, Tlt } from "@clairejs/react";
import { type ReactNode, useState } from "react";
import { Fields } from "ui";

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

import { embeddingModels, type ProxyModel, useLitellmModels } from "../helpers/litellm-probe";
import { notify } from "../helpers/notify";

const LOCAL = "LOCAL";
type Choice = typeof LOCAL | AiProviderType;

//-- why no AI provider can be picked, if none can
const reasonOf = (ai: SettingsAi) => {
    if (!ai.providers.length) return "noProvider";
    const embedding = ai.providers.filter((provider) => embedsWith(provider.type));
    if (!embedding.length) return "anthropicOnly";
    if (!embedding.some((provider) => provider.status === AiProviderStatus.VALID)) return "invalid";
    return undefined;
};

//-- inline edit: the rows keep their height, as everywhere else
const field = { width: 280, maxWidth: "60%" } as const;

//-- The embedding model for agents set up from now on: each agent keeps the model it was set up with, so a change
//-- here never re-embeds anyone's memory. Edited in place: source, model, dimensions.
export function EmbeddingPanel({ memory, ai, onChange }: { memory: SettingsMemory; ai: SettingsAi; onChange: (memory: SettingsMemory) => void }) {
    const current = memory.embedding;
    const usable = ai.providers.filter((provider) => embedsWith(provider.type) && provider.status === AiProviderStatus.VALID).map((provider) => provider.type);
    const reason = reasonOf(ai);

    const [editing, setEditing] = useState(false);
    const [choice, setChoice] = useState<Choice>(LOCAL);
    const [model, setModel] = useState("");
    const [dim, setDim] = useState("");
    const [saving, setSaving] = useState(false);

    //-- Edit starts from what is saved
    const edit = () => {
        setChoice(current.provider && usable.includes(current.provider) ? current.provider : LOCAL);
        setModel(current.source === MemoryEmbedSource.PROVIDER ? current.model : "");
        setDim(current.source === MemoryEmbedSource.PROVIDER ? String(current.dim) : "");
        setEditing(true);
    };

    const provider = choice === LOCAL ? undefined : choice;
    const known = provider ? PROVIDER_EMBED_MODELS[provider] : undefined;
    const pickedModel = !provider ? LOCAL_EMBED_MODEL.model : known ? (known.some((option) => option.model === model) ? model : known[0].model) : model.trim();
    const pickedDim = !provider ? LOCAL_EMBED_MODEL.dim : known ? known.find((option) => option.model === pickedModel)?.dim : Number(dim);

    //-- Agents reach a proxy's embedding model only when it is one of the proxy's allowed models: those are offered,
    //-- narrowed to the embedding ones when the proxy can be asked, and picking one fills in its dimensions when known.
    const proxy = ai.providers.find((item) => item.type === AiProviderType.LITELLM);
    const { probe } = useLitellmModels({ on: editing && provider === AiProviderType.LITELLM, baseUrl: proxy?.baseUrl, secret: proxy?.secret });
    const served = probe.state === "ok" ? embeddingModels(probe) : undefined;
    const proxyModels: ProxyModel[] =
        provider === AiProviderType.LITELLM && proxy
            ? proxy.models.flatMap((name) => (served ? served.filter((option) => option.name === name) : [{ name }]))
            : [];
    const pickProxyModel = (name: string) => {
        setModel(name);
        const dimOf = proxyModels.find((option) => option.name === name)?.dim;
        if (dimOf) setDim(String(dimOf));
    };

    const unchanged = (current.provider ?? LOCAL) === choice && pickedModel === current.model && pickedDim === current.dim;
    const incomplete = !pickedModel || !pickedDim;

    const save = async () => {
        if (saving) return;
        setSaving(true);
        try {
            const saved = await getAPI(CompanySettingsApi).saveEmbedding(
                provider
                    ? { source: MemoryEmbedSource.PROVIDER, provider, model: pickedModel, ...(provider === AiProviderType.LITELLM && { dim: pickedDim }) }
                    : { source: MemoryEmbedSource.LOCAL },
            );
            if (saved) {
                notify({ message: getText(<Tlt id="settings.memory.embed.saved" />), kind: "ok" });
                setEditing(false);
                onChange(saved);
            }
        } finally {
            setSaving(false);
        }
    };

    const sourceName = (value?: AiProviderType) => (value ? getText(<Tlt id={`settings.ai.provider.${value}`} />) : getText(<Tlt id="settings.memory.embed.LOCAL.title" />));

    const rows: { key: string; view: ReactNode; edit: ReactNode }[] = [
        {
            key: "source",
            view: <span>{sourceName(current.provider)}</span>,
            edit: (
                <select className="in" id="em-source" aria-label={getText(<Tlt id="settings.memory.embed.kv.source" />)} value={choice} style={field} onChange={(event) => {
                    setChoice(event.target.value === LOCAL ? LOCAL : usable.find((type) => type === event.target.value) ?? LOCAL);
                    setModel("");
                    setDim("");
                }}>
                    <option value={LOCAL}>{sourceName()}</option>
                    {usable.map((type) => <option key={type} value={type}>{sourceName(type)}</option>)}
                    {reason && <option disabled value="">{getText(<Tlt id="settings.memory.embed.providerUnavailable" data={{ reason: getText(<Tlt id={`settings.memory.embed.reason.${reason}`} />) }} />)}</option>}
                </select>
            ),
        },
        {
            key: "model",
            view: <span className="mono" style={{ fontSize: 12 }}>{current.model}</span>,
            edit: !provider ? (
                <span className="mono" style={{ fontSize: 12 }}>{LOCAL_EMBED_MODEL.model}</span>
            ) : known ? (
                <select className="in" aria-label={getText(<Tlt id="settings.memory.embed.kv.model" />)} value={pickedModel} style={field} onChange={(event) => setModel(event.target.value)}>
                    {known.map((option) => <option key={option.model} value={option.model}>{option.model}</option>)}
                </select>
            ) : proxyModels.length ? (
                <select className="in" aria-label={getText(<Tlt id="settings.memory.embed.kv.model" />)} value={model} style={field} onChange={(event) => pickProxyModel(event.target.value)}>
                    <option value="" disabled>{getText(<Tlt id="settings.memory.embed.pickModel" />)}</option>
                    {model && !proxyModels.some((option) => option.name === model) && <option value={model}>{model}</option>}
                    {proxyModels.map((option) => <option key={option.name} value={option.name}>{option.name}</option>)}
                </select>
            ) : (
                <span className="meta" style={{ maxWidth: "60%", textAlign: "right" }}><Tlt id="settings.memory.embed.noProxyModel" /></span>
            ),
        },
        {
            key: "dim",
            view: <span className="mono" style={{ fontSize: 12 }}>{current.dim}</span>,
            edit:
                provider === AiProviderType.LITELLM ? (
                    <input className="in" aria-label={getText(<Tlt id="settings.memory.embed.kv.dim" />)} value={dim} style={{ ...field, width: 120 }} onChange={(event) => setDim(event.target.value.replace(/\D/g, ""))} inputMode="numeric" placeholder="1536" autoComplete="off" />
                ) : (
                    <span className="mono" style={{ fontSize: 12 }}>{pickedDim}</span>
                ),
        },
    ];

    return (
        <section className="panel" aria-labelledby="emb-h">
            <div className="ph">
                <div style={{ display: "flex", flexDirection: "column", gap: 4 }}>
                    <h2 id="emb-h" className="mono" style={{ margin: 0, fontSize: 17, lineHeight: "24px", fontWeight: 500 }}><Tlt id="settings.memory.embed.title" /></h2>
                    <p className="help"><Tlt id="settings.memory.embed.help" /></p>
                </div>
                {editing ? (
                    <div style={{ display: "flex", gap: 8, flexShrink: 0 }}>
                        <button className="btn ghost sm" type="button" onClick={() => setEditing(false)}><Tlt id="settings.memory.cancel" /></button>
                        <button className="btn secondary sm" type="button" disabled={saving || unchanged || incomplete} aria-busy={saving} onClick={save}><Tlt id="settings.memory.embed.save" /></button>
                    </div>
                ) : (
                    <button className="btn ghost sm" type="button" onClick={edit}><Tlt id="settings.memory.embed.edit" /></button>
                )}
            </div>
            <Fields busy={saving}>
            <div>
                {rows.map((row) => (
                    <div key={row.key} className="kv">
                        <span><Tlt id={`settings.memory.embed.kv.${row.key}`} /></span>
                        {editing ? row.edit : row.view}
                    </div>
                ))}
            </div>
            </Fields>
        </section>
    );
}
