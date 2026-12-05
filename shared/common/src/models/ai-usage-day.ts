import { AbstractModel, Column, Enum, FK, Index, Model } from "@clairejs/core";

import { Tenant } from "./tenant";

//-- what an AI call was for: the company's bill splits mana by it
export enum AiUsagePart {
    CHAT = "chat",
    TASK = "task",
    MEMORY = "memory",
}

//-- One agent's model spend on Platform tokens for one UTC day and part, read from LiteLLM's daily tag activity
//-- (docs/platform-tokens-billing-plan.md §5). Rewritten whole each time the day is read again.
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
export class AiUsageDay extends AbstractModel {
    @Column({ isRequired: true, ...FK({ model: Tenant }) })
    tenantId!: string;

    @Column({ isRequired: true })
    agentId!: string;

    @Column({ description: "UTC day, YYYY-MM-DD", isRequired: true, textLength: 10 })
    day!: string;

    @Column({ isRequired: true, ...Enum(AiUsagePart) })
    part!: AiUsagePart;

    @Column({ isRequired: true, description: "At the platform price (1,000 mana = $1)", floating: true })
    mana!: number;
}
