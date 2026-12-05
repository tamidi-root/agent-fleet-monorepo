import { AbstractModel, Column, Enum, FK, Index, Model } from "@clairejs/core";

import { AiUsagePart } from "./ai-usage-day";
import { Tenant } from "./tenant";

//-- One agent's model spend on the company's own keys (or its own LiteLLM proxy) for one UTC day and part, as the
//-- agent reports it: the platform never sees those calls. Shown on the bill, not billed.
@Model()
@Index(
    [
        ["tenantId", 1],
        ["day", 1],
        ["agentId", 1],
        ["part", 1],
    ],
    { unique: true },
)
export class OwnKeyUsageDay extends AbstractModel {
    @Column({ isRequired: true, ...FK({ model: Tenant }) })
    tenantId!: string;

    @Column({ isRequired: true })
    agentId!: string;

    @Column({ description: "UTC day, YYYY-MM-DD", isRequired: true, textLength: 10 })
    day!: string;

    @Column({ isRequired: true, ...Enum(AiUsagePart) })
    part!: AiUsagePart;

    @Column({ isRequired: true, description: "At the provider's list price, millionths of a USD" })
    microUsd!: number;
}
