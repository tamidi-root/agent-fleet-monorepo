import { AbstractModel, Column, DataType, Enum, FK, Index, Model } from "@clairejs/core";

import type { Envelope } from "../crypto/envelope";
import { Tenant } from "./tenant";

export enum AiProviderType {
    ANTHROPIC = "ANTHROPIC",
    OPENAI = "OPENAI",
    GEMINI = "GEMINI",
    LITELLM = "LITELLM", //-- an existing LiteLLM proxy
    PLATFORM = "PLATFORM", //-- platform tokens: the platform's LiteLLM, prepaid in mana (docs/platform-tokens-billing-plan.md)
}

export enum AiProviderStatus {
    VALID = "VALID",
    INVALID = "INVALID",
    OFF = "OFF",
}

//-- Model provider keys of a tenant. The key itself goes to the tenant's secrets; only a mask is kept here.
@Model()
@Index(
    [
        ["tenantId", 1],
        ["type", 1],
    ],
    { unique: true },
)
export class AiProvider extends AbstractModel {
    @Column({ isRequired: true, ...FK({ model: Tenant }) })
    tenantId!: string;

    @Column({ isRequired: true, ...Enum(AiProviderType) })
    type!: AiProviderType;

    @Column({ isRequired: true, ...Enum(AiProviderStatus) })
    status!: AiProviderStatus;

    @Column({ description: "Masked key, e.g. sk-ant-…9QwT", textLength: 64 })
    keyMask?: string;

    @Column({ description: "The key as a secret card: an envelope for the tenant key and the company's agents", dataType: DataType.OBJECT })
    secret?: Envelope;

    @Column({ description: "Proxy URL (LiteLLM)", textLength: 512 })
    baseUrl?: string;

    @Column({ description: "Models agents may use", vectorProps: { elementDataType: DataType.STRING } })
    models?: string[];

    @Column({ description: "Order of use: agents use the first provider with credit left, 0 first" })
    priority?: number;
}
