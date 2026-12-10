import { Tlt } from "@clairejs/react";

import type { Probe } from "../helpers/litellm-probe";

//-- How looking up a LiteLLM proxy's models went, under the models field: the models themselves are in its list.
//-- A proxy the browser can't reach says why; names can still be typed.
export function ProxyModels({ probe, retry }: { probe: Probe; retry: () => void }) {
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
    if (probe.state === "ok" && !probe.models.length) {
        return <span className="meta" role="status"><Tlt id="settings.ai.probe.none" /></span>;
    }
    return null;
}
