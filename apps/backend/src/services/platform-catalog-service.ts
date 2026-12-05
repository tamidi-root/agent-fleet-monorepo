import { AbstractLogger, Register } from "@clairejs/core";
import { AbstractDbAdapter } from "@clairejs/orm";
import { AbstractService } from "@clairejs/server";

import {
    DEFAULT_MANA_MARKUP_PCT,
    MarkupChange,
    type MarkupProvider,
    MAX_MANA_MARKUP_PCT,
    PlatformModel,
    PlatformModelKind,
    type PlatformTokensSettings,
    type SavePlatformMarkupBody,
    type SystemSetting,
} from "common";

import { Errors } from "../utils/errors";
import { clearable } from "./project-service";
import { type CostMarginConfig, LitellmClient, LitellmError } from "./litellm-client";
import { SystemSettingService } from "./system-setting-service";

//-- SystemSetting field and LiteLLM cost-margin key of each provider's own markup
const PROVIDER_MARKUP = {
    ANTHROPIC: { setting: "MANA_MARKUP_ANTHROPIC_PCT", litellm: "anthropic", body: "anthropicPct" },
    OPENAI: { setting: "MANA_MARKUP_OPENAI_PCT", litellm: "openai", body: "openaiPct" },
    GEMINI: { setting: "MANA_MARKUP_GEMINI_PCT", litellm: "gemini", body: "geminiPct" },
} as const satisfies Record<MarkupProvider, { setting: keyof SystemSetting; litellm: string; body: keyof SavePlatformMarkupBody }>;

const CHANGES_SHOWN = 20;

//-- The Platform tokens catalog and markup (docs/platform-tokens-billing-plan.md §4.3). The markup lives in
//-- SystemSetting and is written to the platform LiteLLM's cost margin, which prices every call.
@Register()
export class PlatformCatalogService extends AbstractService {
    constructor(
        protected readonly db: AbstractDbAdapter,
        private readonly logger: AbstractLogger,
        private readonly litellm: LitellmClient,
        private readonly settings: SystemSettingService,
    ) {
        super(db);
    }

    async models(kind?: PlatformModelKind) {
        const all = await this.db.use(PlatformModel).getRecords(kind ? { _eq: { kind } } : {}, { order: [{ createdAt: "asc" }] });
        return all.map((record) => record.model);
    }

    //-- what a company's team on LiteLLM may call: the chat models it allowed, and every catalog embedding model
    async teamModels(chatModels: string[]) {
        return [...new Set([...chatModels, ...(await this.models(PlatformModelKind.EMBEDDING))])];
    }

    async get(): Promise<PlatformTokensSettings> {
        const [settings, catalog, changes] = await Promise.all([
            this.settings.getSettings(),
            this.db.use(PlatformModel).getRecords({}, { order: [{ createdAt: "asc" }] }),
            this.db.use(MarkupChange).getRecords({}, { order: [{ createdAt: "desc" }], limit: CHANGES_SHOWN }),
        ]);
        let inSync = false;
        if (this.litellm.configured) {
            try {
                inSync = sameMargin(await this.litellm.getCostMargin(), marginOf(settings));
            } catch (err: unknown) {
                if (!(err instanceof LitellmError)) throw err;
            }
        }
        return {
            configured: this.litellm.configured,
            defaultPct: settings?.MANA_MARKUP_PCT ?? DEFAULT_MANA_MARKUP_PCT,
            anthropicPct: settings?.MANA_MARKUP_ANTHROPIC_PCT,
            openaiPct: settings?.MANA_MARKUP_OPENAI_PCT,
            geminiPct: settings?.MANA_MARKUP_GEMINI_PCT,
            inSync,
            catalog: catalog.map((record) => ({ model: record.model, kind: record.kind })),
            changes: changes.map((change) => ({
                adminEmail: change.adminEmail,
                provider: change.provider,
                beforePct: change.beforePct,
                afterPct: change.afterPct,
                at: change.createdAt,
            })),
        };
    }

    //-- LiteLLM first: if it refuses, nothing is saved here either
    async saveMarkup(body: SavePlatformMarkupBody, adminEmail: string) {
        const pcts = [body.defaultPct, ...Object.values(PROVIDER_MARKUP).map((provider) => body[provider.body])];
        if (pcts.some((pct) => pct !== undefined && pct !== null && (!Number.isInteger(pct) || pct < 0 || pct > MAX_MANA_MARKUP_PCT))) {
            throw Errors.BAD_USER_INPUT(`Markups are whole percents from 0 to ${MAX_MANA_MARKUP_PCT}`);
        }
        const before = await this.settings.getSettings();
        const update = clearable<SystemSetting>({
            MANA_MARKUP_PCT: body.defaultPct,
            ...Object.fromEntries(Object.values(PROVIDER_MARKUP).map((provider) => [provider.setting, body[provider.body] ?? null])),
        });
        const after = { ...before, ...update } as SystemSetting;

        await this.writeMargin(marginOf(after));
        await this.settings.saveSettings(update);

        const changes: Partial<MarkupChange>[] = [];
        if ((before?.MANA_MARKUP_PCT ?? DEFAULT_MANA_MARKUP_PCT) !== body.defaultPct) {
            changes.push({ adminEmail, beforePct: before?.MANA_MARKUP_PCT ?? DEFAULT_MANA_MARKUP_PCT, afterPct: body.defaultPct });
        }
        for (const [name, provider] of Object.entries(PROVIDER_MARKUP)) {
            const was = before?.[provider.setting] ?? undefined;
            const now = body[provider.body] ?? undefined;
            if (was !== now) changes.push({ adminEmail, provider: name, beforePct: was, afterPct: now });
        }
        for (const change of changes) {
            await this.db.use(MarkupChange).createOne(change);
        }
        this.logger.info("Platform tokens markup saved", { adminEmail, changes: changes.length });
        return this.get();
    }

    //-- hourly (with the reconcile job): LiteLLM's margin is set again if it drifted (a restart without its database)
    async syncMargin() {
        if (!this.litellm.configured) return;
        const wanted = marginOf(await this.settings.getSettings());
        try {
            if (!sameMargin(await this.litellm.getCostMargin(), wanted)) {
                await this.litellm.setCostMargin(wanted);
                this.logger.info("Platform tokens: LiteLLM cost margin set again", wanted);
            }
        } catch (err: unknown) {
            if (!(err instanceof LitellmError)) throw err;
            this.logger.warn("Platform tokens: LiteLLM cost margin not checked", { message: err.message });
        }
    }

    //-- a model LiteLLM serves under that name, of that kind
    async addModel(model: string, kind: PlatformModelKind) {
        const name = model.trim();
        if (!name) throw Errors.BAD_USER_INPUT("Model name is required");
        if (await this.db.use(PlatformModel).getOne({ _eq: { model: name } }, { projection: ["id"] })) {
            throw Errors.BAD_USER_INPUT(`${name} is already in the catalog`);
        }
        const served = await this.wrap(() => this.litellm.modelInfo());
        const found = served.find((item) => item.model_name === name);
        if (!found) throw Errors.BAD_USER_INPUT(`The platform LiteLLM doesn't serve ${name}`);
        const mode = found.model_info?.mode;
        if (mode && (mode === "embedding") !== (kind === PlatformModelKind.EMBEDDING)) {
            throw Errors.BAD_USER_INPUT(`${name} is a ${mode} model on LiteLLM`);
        }
        await this.db.use(PlatformModel).createOne({ model: name, kind });
        return this.get();
    }

    //-- companies that allowed it keep it in their list; their agents can't call it anymore (the hourly reconcile sets
    //-- the teams' models again)
    async removeModel(model: string) {
        await this.db.use(PlatformModel).deleteMany({ _eq: { model } });
        return this.get();
    }

    private async writeMargin(margin: CostMarginConfig) {
        await this.wrap(async () => {
            await this.litellm.setCostMargin(margin);
            const saved = await this.litellm.getCostMargin();
            if (!sameMargin(saved, margin)) {
                throw new LitellmError(`LiteLLM kept ${JSON.stringify(saved)} instead of ${JSON.stringify(margin)}`, 0);
            }
        });
    }

    private async wrap<T>(run: () => Promise<T>) {
        try {
            return await run();
        } catch (err: unknown) {
            if (err instanceof LitellmError) throw Errors.LITELLM_FAILED(err.message);
            throw err;
        }
    }
}

//-- the cost margin LiteLLM should have: fractions, the default as "global"
export const marginOf = (settings?: Partial<SystemSetting>): CostMarginConfig => {
    const margin: CostMarginConfig = { global: (settings?.MANA_MARKUP_PCT ?? DEFAULT_MANA_MARKUP_PCT) / 100 };
    for (const provider of Object.values(PROVIDER_MARKUP)) {
        const pct = settings?.[provider.setting];
        if (pct !== undefined && pct !== null) margin[provider.litellm] = pct / 100;
    }
    return margin;
};

const sameMargin = (a: CostMarginConfig, b: CostMarginConfig) => {
    const keys = new Set([...Object.keys(a), ...Object.keys(b)]);
    return [...keys].every((key) => typeof a[key] === "number" && typeof b[key] === "number" && Math.abs(a[key] - b[key]) < 1e-9);
};
