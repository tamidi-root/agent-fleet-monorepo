import { AbstractLogger, Register } from "@clairejs/core";
import { AbstractDbAdapter } from "@clairejs/orm";
import { AbstractService } from "@clairejs/server";

import { Agent, AiUsageDay, AiUsagePart, MANA_PER_USD, OwnKeyUsageDay, type RuntimePartSpend } from "common";

import { LitellmClient, LitellmError } from "./litellm-client";

const DAY_MS = 24 * 60 * 60 * 1000;
const PARTS = Object.values(AiUsagePart);
const tagOf = (part: AiUsagePart) => `part:${part}`;
//-- one report's most per part ($1,000): a runtime fault mustn't fill the bill
const MAX_REPORT_MICRO_USD = 1_000_000_000;

const sumByAgent = <T extends { agentId: string; part: AiUsagePart }>(rows: T[], value: (row: T) => number) => {
    const usage = new Map<string, Record<AiUsagePart, number>>();
    for (const row of rows) {
        const parts = usage.get(row.agentId) || { [AiUsagePart.CHAT]: 0, [AiUsagePart.TASK]: 0, [AiUsagePart.MEMORY]: 0 };
        parts[row.part] += value(row);
        usage.set(row.agentId, parts);
    }
    return usage;
};
export const dayOf = (at: number) => new Date(at).toISOString().slice(0, 10);

//-- Platform tokens usage per agent, day and part (docs/platform-tokens-billing-plan.md §5): LiteLLM's daily tag
//-- activity, split by key (key alias = agent id). Spend is at the platform price, so mana = spend × 1000.
@Register()
export class AiUsageService extends AbstractService {
    constructor(
        protected readonly db: AbstractDbAdapter,
        private readonly logger: AbstractLogger,
        private readonly litellm: LitellmClient,
    ) {
        super(db);
    }

    //-- hourly: yesterday (now complete) and today (so far)
    async readRecent(now = Date.now()) {
        if (!this.litellm.configured) return 0;
        try {
            return await this.read(dayOf(now - DAY_MS), dayOf(now));
        } catch (err: unknown) {
            if (!(err instanceof LitellmError)) throw err;
            this.logger.warn("Platform tokens: usage not read from LiteLLM", { message: err.message });
            return 0;
        }
    }

    //-- [start, end] (YYYY-MM-DD): each (agent, day, part) LiteLLM reports is written whole
    async read(start: string, end: string) {
        const days = await this.litellm.tagDays(PARTS.map(tagOf), start, end);
        const rows = new Map<string, { agentId: string; day: string; part: AiUsagePart; mana: number }>();
        for (const day of days) {
            for (const part of PARTS) {
                const entity = day.breakdown?.entities?.[tagOf(part)];
                for (const key of Object.values(entity?.api_key_breakdown || {})) {
                    const agentId = key.metadata?.key_alias;
                    const spend = key.metrics?.spend || 0;
                    if (!agentId || spend <= 0) continue;
                    const id = `${agentId}:${day.date}:${part}`;
                    const row = rows.get(id) || { agentId, day: day.date, part, mana: 0 };
                    row.mana += spend * MANA_PER_USD;
                    rows.set(id, row);
                }
            }
        }
        if (!rows.size) return 0;

        //-- the company of each agent (keys of deleted agents still count: the spend happened)
        const agentIds = [...new Set([...rows.values()].map((row) => row.agentId))];
        const agents = await this.db.use(Agent).getByIds(agentIds, { projection: ["id", "tenantId"] });
        const tenantOf = new Map(agents.map((agent) => [String(agent.id), String(agent.tenantId)]));

        let written = 0;
        for (const row of rows.values()) {
            const tenantId = tenantOf.get(row.agentId);
            if (!tenantId) continue;
            const where = { tenantId, agentId: row.agentId, day: row.day, part: row.part };
            const existing = await this.db.use(AiUsageDay).getOne({ _eq: where }, { projection: ["id"] });
            if (existing) await this.db.use(AiUsageDay).updateById(existing.id, { mana: row.mana });
            else await this.db.use(AiUsageDay).createOne({ ...where, mana: row.mana });
            written++;
        }
        return written;
    }

    //-- a company's mana per agent and part in a month (YYYY-MM)
    async byAgent(tenantId: string, month: string) {
        const rows = await this.db.use(AiUsageDay).getRecords({ _and: [{ _eq: { tenantId } }, { _regex: { day: `^${month}-` } }] });
        return sumByAgent(rows, (row) => row.mana);
    }

    //-- an agent's report of its spend on the company's own keys since its last one, added to today's rows
    async addOwnKey(tenantId: string, agentId: string, spend: RuntimePartSpend, now = Date.now()) {
        const day = dayOf(now);
        for (const part of PARTS) {
            const value = spend[part];
            if (!Number.isInteger(value) || !value || value <= 0) continue;
            const microUsd = Math.min(value, MAX_REPORT_MICRO_USD);
            const where = { tenantId, agentId, day, part };
            const existing = await this.db.use(OwnKeyUsageDay).getOne({ _eq: where }, { projection: ["id", "microUsd"] });
            if (existing) {
                await this.db.use(OwnKeyUsageDay).updateById(existing.id, { microUsd: existing.microUsd + microUsd });
            } else {
                await this.db.use(OwnKeyUsageDay).createOne({ ...where, microUsd });
            }
        }
    }

    //-- a company's own-key spend per agent and part in a month (YYYY-MM), USD
    async ownKeyByAgent(tenantId: string, month: string) {
        const rows = await this.db.use(OwnKeyUsageDay).getRecords({ _and: [{ _eq: { tenantId } }, { _regex: { day: `^${month}-` } }] });
        return sumByAgent(rows, (row) => row.microUsd / 1_000_000);
    }
}
