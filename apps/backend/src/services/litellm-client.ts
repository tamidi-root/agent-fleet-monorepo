import { Register } from "@clairejs/core";

import { config } from "../config/config";
import { Errors } from "../utils/errors";

//-- The platform's LiteLLM (docs/platform-tokens-billing-plan.md §2), managed with its master key. One team per company
//-- (team_id = tenant id, max_budget = mana bought / 1000, never reset) and one key per agent (key_alias = agent id).
//-- Paths and fields are LiteLLM 1.112.2's.

export interface LitellmTeam {
    team_id: string;
    max_budget?: number | null;
    spend?: number;
    blocked?: boolean;
    models?: string[];
}

export interface LitellmKey {
    //-- the raw key: only in the response of generate / regenerate
    key: string;
    //-- its hash: what /key/block and /key/unblock take
    token: string;
    key_alias?: string;
    team_id?: string;
}

interface LitellmKeyRow {
    token?: string | null;
    key_alias?: string | null;
    team_id?: string | null;
    blocked?: boolean | null;
}

//-- one day of /tag/daily/activity: spend per tag, and within it per key
export interface LitellmTagDay {
    date: string;
    breakdown?: {
        entities?: Record<string, { metrics?: { spend?: number }; api_key_breakdown?: Record<string, { metrics?: { spend?: number }; metadata?: { key_alias?: string | null } }> }>;
    };
}

//-- fractions: { global: 0.2, anthropic: 0.15 }
export type CostMarginConfig = Record<string, number>;

export class LitellmError extends Error {
    constructor(
        message: string,
        readonly status: number,
    ) {
        super(message);
    }
}

@Register()
export class LitellmClient {
    get configured() {
        return !!config.LITELLM_MASTER_KEY?.trim() && !!config.LITELLM_URL;
    }

    //-- where agents send their calls (OpenAI-compatible)
    get baseUrl() {
        return (config.LITELLM_URL || "").replace(/\/+$/, "");
    }

    //-- the team keeps its spend; max_budget is set absolutely (a retried sync can't add twice). No budget_duration:
    //-- the budget never resets. Prompts are never stored in spend logs, whatever the proxy's general setting.
    async createTeam(input: { tenantId: string; name: string; maxBudgetUsd: number; models: string[] }) {
        return await this.call<LitellmTeam>("POST", "/team/new", {
            team_id: input.tenantId,
            team_alias: input.name,
            max_budget: input.maxBudgetUsd,
            models: input.models,
            metadata: { tenantId: input.tenantId, store_prompts_in_spend_logs: false },
        });
    }

    async updateTeam(tenantId: string, update: { maxBudgetUsd?: number; models?: string[] }) {
        return await this.call<LitellmTeam>("POST", "/team/update", {
            team_id: tenantId,
            ...(update.maxBudgetUsd !== undefined && { max_budget: update.maxBudgetUsd }),
            ...(update.models && { models: update.models }),
        });
    }

    //-- undefined when the team doesn't exist
    async teamInfo(tenantId: string): Promise<LitellmTeam | undefined> {
        try {
            const info = await this.call<{ team_info?: LitellmTeam }>("GET", `/team/info?team_id=${encodeURIComponent(tenantId)}`);
            return info.team_info;
        } catch (err: unknown) {
            if (err instanceof LitellmError && (err.status === 404 || err.status === 400)) {
                return undefined;
            }
            throw err;
        }
    }

    async blockTeam(tenantId: string, blocked: boolean) {
        await this.call("POST", blocked ? "/team/block" : "/team/unblock", { team_id: tenantId });
    }

    async generateKey(input: { tenantId: string; agentId: string }) {
        return await this.call<LitellmKey>("POST", "/key/generate", {
            team_id: input.tenantId,
            key_alias: input.agentId,
            metadata: { tenantId: input.tenantId, agentId: input.agentId },
        });
    }

    //-- the keys of a company's team (aliases are agent ids)
    async teamKeys(tenantId: string): Promise<LitellmKeyRow[]> {
        const rows: LitellmKeyRow[] = [];
        for (let page = 1; ; page++) {
            const result = await this.call<{ keys?: LitellmKeyRow[]; total_pages?: number }>(
                "GET",
                `/key/list?team_id=${encodeURIComponent(tenantId)}&return_full_object=true&page=${page}&size=100`,
            );
            rows.push(...(result.keys || []));
            if (!result.total_pages || page >= result.total_pages) {
                return rows;
            }
        }
    }

    //-- by the key's hash (the alias is not accepted here)
    async blockKey(tokenHash: string, blocked: boolean) {
        await this.call("POST", blocked ? "/key/block" : "/key/unblock", { key: tokenHash });
    }

    //-- by alias; a key already gone is not an error
    async deleteKeys(agentIds: string[]) {
        if (!agentIds.length) return;
        try {
            await this.call("POST", "/key/delete", { key_aliases: agentIds });
        } catch (err: unknown) {
            if (!(err instanceof LitellmError && err.status === 404)) {
                throw err;
            }
        }
    }

    //-- the models the proxy serves (public name, and the mode set when it was added)
    async modelInfo() {
        const result = await this.call<{ data?: { model_name: string; model_info?: { mode?: string } }[] }>("GET", "/model/info");
        return result.data || [];
    }

    async getCostMargin() {
        const result = await this.call<{ values?: CostMarginConfig } & CostMarginConfig>("GET", "/config/cost_margin_config");
        return result.values ?? result;
    }

    async setCostMargin(margin: CostMarginConfig) {
        await this.call("PATCH", "/config/cost_margin_config", margin);
    }

    //-- spend per tag and key for [start, end] (YYYY-MM-DD), all pages
    async tagDays(tags: string[], start: string, end: string): Promise<LitellmTagDay[]> {
        const days: LitellmTagDay[] = [];
        for (let page = 1; ; page++) {
            const query = new URLSearchParams({ tags: tags.join(","), start_date: start, end_date: end, page: String(page), page_size: "100" });
            const result = await this.call<{ results?: LitellmTagDay[]; metadata?: { total_pages?: number } }>("GET", `/tag/daily/activity?${query}`);
            days.push(...(result.results || []));
            if (!result.metadata?.total_pages || page >= result.metadata.total_pages) {
                return days;
            }
        }
    }

    private async call<T = unknown>(method: "GET" | "POST" | "PATCH", path: string, body?: unknown): Promise<T> {
        const key = config.LITELLM_MASTER_KEY?.trim();
        if (!key || !config.LITELLM_URL) {
            throw Errors.LITELLM_NOT_CONFIGURED("Platform tokens aren't configured on this server");
        }

        let response: Response;
        try {
            response = await fetch(`${this.baseUrl}${path}`, {
                method,
                headers: { authorization: `Bearer ${key}`, ...(body !== undefined && { "content-type": "application/json" }) },
                ...(body !== undefined && { body: JSON.stringify(body) }),
                signal: AbortSignal.timeout(15000),
            });
        } catch (err: unknown) {
            throw new LitellmError(`LiteLLM unreachable: ${err instanceof Error ? err.message : String(err)}`, 0);
        }

        const text = await response.text();
        if (!response.ok) {
            throw new LitellmError(`LiteLLM ${method} ${path.split("?")[0]}: ${response.status} ${text.slice(0, 300)}`, response.status);
        }
        return (text ? JSON.parse(text) : {}) as T;
    }
}
