import { useEffect, useState } from "react";

import { contentContext, type Envelope, AiProviderType } from "common";

import type { Suggestion } from "../components/tag-input";
import { openContent, unlockedTenantId } from "./keys";

//-- A model the proxy serves, by the name agents call it with. mode and dim come from /v1/model/info when the proxy
//-- has them (an embedding model's output_vector_size); /v1/models alone gives the names only.
export interface ProxyModel {
    name: string;
    mode?: string;
    dim?: number;
}

//-- unreachable: no answer the browser could read (the proxy is down, internal, or blocks calls from other sites);
//-- auth: the key was refused; failed: any other answer
export type ProbeProblem = "unreachable" | "auth" | "failed";

export type Probe = { state: "idle" | "loading" } | { state: "ok"; models: ProxyModel[] } | { state: "error"; problem: ProbeProblem };

const TIMEOUT_MS = 8000;

class ProbeError extends Error {
    constructor(readonly problem: ProbeProblem) {
        super(problem);
    }
}

export const proxyUrlOk = (url: string) => /^https?:\/\/[^\s/]+/.test(url.trim());

const get = async (url: string, key: string | undefined, signal: AbortSignal): Promise<unknown> => {
    let response: Response;
    try {
        response = await fetch(url, { headers: key ? { authorization: `Bearer ${key}` } : {}, signal, credentials: "omit" });
    } catch (error) {
        if (signal.aborted) throw error;
        throw new ProbeError("unreachable");
    }
    if (response.status === 401 || response.status === 403) throw new ProbeError("auth");
    if (!response.ok) throw new ProbeError("failed");
    try {
        return await response.json();
    } catch {
        throw new ProbeError("failed");
    }
};

const listOf = (body: unknown): Record<string, unknown>[] => {
    const data = (body as { data?: unknown } | null)?.data;
    return Array.isArray(data) ? data.filter((item): item is Record<string, unknown> => !!item && typeof item === "object") : [];
};

//-- The models the key may use on a LiteLLM proxy, as the agents will see them: the model names the proxy gives
//-- (its model_list aliases), one entry per name.
export const probeLitellm = async (baseUrl: string, key: string | undefined, signal: AbortSignal): Promise<ProxyModel[]> => {
    const base = baseUrl.trim().replace(/\/+$/, "").replace(/\/v1$/, "");
    const byName = new Map<string, ProxyModel>();
    try {
        for (const item of listOf(await get(`${base}/v1/model/info`, key, signal))) {
            const name = typeof item.model_name === "string" ? item.model_name : undefined;
            if (!name) continue;
            const info = (item.model_info ?? {}) as { mode?: unknown; output_vector_size?: unknown };
            const known = byName.get(name);
            byName.set(name, {
                name,
                mode: known?.mode ?? (typeof info.mode === "string" ? info.mode : undefined),
                dim: known?.dim ?? (typeof info.output_vector_size === "number" && info.output_vector_size > 0 ? info.output_vector_size : undefined),
            });
        }
    } catch (error) {
        //-- model info is an extra: an older proxy, or one that keeps it for admins, still lists the names
        if (!(error instanceof ProbeError) || error.problem === "unreachable") throw error;
    }
    if (!byName.size) {
        for (const item of listOf(await get(`${base}/v1/models`, key, signal))) {
            if (typeof item.id === "string" && !byName.has(item.id)) byName.set(item.id, { name: item.id });
        }
    }
    return [...byName.values()].sort((a, b) => a.name.localeCompare(b.name));
};

//-- the key saved for the proxy, opened with the company key in this browser
export const savedProxyKey = async (secret: Envelope | undefined): Promise<string | undefined> => {
    if (!secret) return undefined;
    const card = (await openContent(secret, contentContext.aiProvider(unlockedTenantId(), AiProviderType.LITELLM))) as { key?: unknown } | null;
    return typeof card?.key === "string" ? card.key : undefined;
};

//-- Lists the proxy's models while the inputs hold still: key is the one typed in, else the saved one is opened.
//-- Not run when off or without a URL.
export function useLitellmModels({ on, baseUrl, key, secret }: { on: boolean; baseUrl?: string; key?: string; secret?: Envelope }) {
    const [attempt, setAttempt] = useState(0);
    //-- an answer counts only for the inputs it was asked with
    const [answer, setAnswer] = useState<{ asked: string; probe: Probe }>();
    const url = baseUrl?.trim() || "";
    const typed = key?.trim() || "";
    const active = on && proxyUrlOk(url);
    const asked = `${attempt}|${url}|${typed}`;

    useEffect(() => {
        if (!active) return;
        let current = true;
        const controller = new AbortController();
        const timer = window.setTimeout(async () => {
            const timeout = window.setTimeout(() => controller.abort(), TIMEOUT_MS);
            let probe: Probe;
            try {
                probe = { state: "ok", models: await probeLitellm(url, typed || (await savedProxyKey(secret)), controller.signal) };
            } catch (error) {
                //-- an abort that isn't new input is the timeout: no answer
                probe = { state: "error", problem: error instanceof ProbeError ? error.problem : controller.signal.aborted ? "unreachable" : "failed" };
            } finally {
                window.clearTimeout(timeout);
            }
            if (current) setAnswer({ asked, probe });
        }, 500);
        return () => {
            current = false;
            window.clearTimeout(timer);
            controller.abort();
        };
    }, [active, asked, url, typed, secret]);

    const probe: Probe = !active ? { state: "idle" } : answer?.asked === asked ? answer.probe : { state: "loading" };
    return { probe, retry: () => setAttempt((count) => count + 1) };
}

//-- the proxy's embedding models: those it marks as such, or every one when it doesn't say
export const embeddingModels = (probe: Probe) => (probe.state === "ok" ? probe.models.filter((model) => !model.mode || model.mode === "embedding") : []);

//-- every model the proxy serves, for the allowed models field; embedding ones carry the note (agents reach a proxy's
//-- embedding model only when it is allowed too)
export const proxySuggestions = (probe: Probe, embeddingNote: string): Suggestion[] =>
    probe.state === "ok" ? probe.models.map((model) => ({ value: model.name, note: model.mode === "embedding" ? embeddingNote : undefined })) : [];
