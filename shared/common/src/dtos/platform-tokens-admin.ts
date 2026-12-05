import { Data, DataType, ElementDto, Enum, Field } from "@clairejs/core";

import { PlatformModelKind } from "../models/platform-model";

//-- the providers a markup can be set for, as LiteLLM names them in its cost margin
export const MARKUP_PROVIDERS = ["ANTHROPIC", "OPENAI", "GEMINI"] as const;
export type MarkupProvider = (typeof MARKUP_PROVIDERS)[number];
export const DEFAULT_MANA_MARKUP_PCT = 20;
export const MAX_MANA_MARKUP_PCT = 500;

@Data()
export class PlatformCatalogModel {
    @Field({ isRequired: true })
    model!: string;

    @Field({ isRequired: true, ...Enum(PlatformModelKind) })
    kind!: PlatformModelKind;
}

@Data()
export class MarkupChangeInfo {
    @Field({ isRequired: true })
    adminEmail!: string;

    @Field({ description: "Unset: the default markup" })
    provider?: string;

    @Field({ floating: true })
    beforePct?: number;

    @Field({ floating: true })
    afterPct?: number;

    @Field({ isRequired: true, isTimestamp: true })
    at!: number;
}

@Data()
export class PlatformTokensSettings {
    @Field({ description: "LITELLM_URL and LITELLM_MASTER_KEY are set", isRequired: true })
    configured!: boolean;

    @Field({ isRequired: true, floating: true })
    defaultPct!: number;

    @Field({ floating: true })
    anthropicPct?: number;

    @Field({ floating: true })
    openaiPct?: number;

    @Field({ floating: true })
    geminiPct?: number;

    @Field({ description: "LiteLLM's cost margin matches these settings", isRequired: true })
    inSync!: boolean;

    @Field({ isRequired: true, ...ElementDto(PlatformCatalogModel), vectorProps: { elementDataType: DataType.OBJECT } })
    catalog!: PlatformCatalogModel[];

    @Field({ isRequired: true, ...ElementDto(MarkupChangeInfo), vectorProps: { elementDataType: DataType.OBJECT } })
    changes!: MarkupChangeInfo[];
}

@Data()
export class SavePlatformMarkupBody {
    @Field({ isRequired: true, floating: true })
    defaultPct!: number;

    @Field({ floating: true, description: "Unset: the default" })
    anthropicPct?: number;

    @Field({ floating: true })
    openaiPct?: number;

    @Field({ floating: true })
    geminiPct?: number;
}

@Data()
export class AddPlatformModelBody {
    @Field({ isRequired: true })
    model!: string;

    @Field({ isRequired: true, ...Enum(PlatformModelKind) })
    kind!: PlatformModelKind;
}
