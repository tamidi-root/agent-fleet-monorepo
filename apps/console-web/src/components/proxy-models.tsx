import { Tlt } from "@clairejs/react";

import { modelsFor, type Probe } from "../helpers/litellm-probe";

//-- The chat models found on a LiteLLM proxy that aren't picked yet, each added with a click. Model names can still be
//-- typed: a proxy the browser can't reach says why.
export function ProxyModels({ probe, retry, values, onAdd }: { probe: Probe; retry: () => void; values: string[]; onAdd: (models: string[]) => void }) {
    if (probe.state === "idle") return null;
    if (probe.state === "loading") {
        return <span className="meta" role="status"><Tlt id="settings.ai.probe.loading" /></span>;
    }
    if (probe.state === "error") {
        return (
            <div role="status" style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
                <span className="meta"><Tlt id={`settings.ai.probe.${probe.problem}`} /></span>
                <button className="btn ghost sm" type="button" onClick={retry}><Tlt id="settings.ai.probe.retry" /></button>
            </div>
        );
    }
    const found = modelsFor(probe, "chat").map((model) => model.name);
    const left = found.filter((name) => !values.includes(name));
    if (!left.length) {
        return <span className="meta" role="status"><Tlt id={found.length ? "settings.ai.probe.allAdded" : "settings.ai.probe.none"} /></span>;
    }
    return (
        <div role="group" aria-labelledby="pm-l" style={{ display: "flex", gap: 6, flexWrap: "wrap", alignItems: "center" }}>
            <span id="pm-l" className="meta"><Tlt id="settings.ai.probe.found" /></span>
            {left.map((name) => (
                <button key={name} className="chip" type="button" onClick={() => onAdd([name])}>+ {name}</button>
            ))}
            {left.length > 1 && (
                <button className="btn ghost sm" type="button" onClick={() => onAdd(left)}><Tlt id="settings.ai.probe.addAll" /></button>
            )}
        </div>
    );
}
