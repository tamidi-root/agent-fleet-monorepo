import { AbstractModel, Column, Model } from "@clairejs/core";

//-- A company (tenant). Its agents, computers, memory and model keys are tenant property: platform
//-- admin endpoints only read the account fields and counts (design notes §14a).
@Model()
export class Tenant extends AbstractModel {
    @Column({ description: "Company name", isRequired: true, textLength: 128 })
    name!: string;

    @Column({ description: "User id of the owner", isRequired: true })
    ownerId!: string;

    @Column({ description: "When the owner accepted the terms", isTimestamp: true })
    termsAcceptedAt?: number;

    @Column({ description: "Whether the platform has suspended this tenant" })
    suspended?: boolean;

    @Column({ isTimestamp: true, description: "A bill is unpaid past its due date: read-only, agents stopped, until it's paid" })
    restrictedAt?: number;

    //-- spend limits, cents
    @Column({ description: "Company spend cap per month" })
    capCents?: number;

    @Column({ description: "Default monthly budget for a new agent" })
    agentBudgetCents?: number;

    @Column({ description: "Warn the owner at this share of the cap, percent" })
    warnAtPct?: number;

    //-- memory (design/memory-settings-plan.md): the default MemorySetting, for agents set up from now on
    @Column({ description: "Default memory setting (MemorySetting id)" })
    memorySettingId?: string;

    @Column({ description: "ExternalId the company's AWS roles require from the platform", textLength: 64 })
    memoryExternalId?: string;

    @Column({ description: "Hash of the one-time token in the AWS quick-create link", textLength: 64 })
    memoryConnectTokenHash?: string;

    @Column({ description: "When the quick-create token expires", isTimestamp: true })
    memoryConnectExpiresAt?: number;

    @Column({ description: "Bytes in platform storage at the last measurement" })
    memoryUsageBytes?: number;

    @Column({ description: "When platform storage was last measured", isTimestamp: true })
    memoryUsageAt?: number;

    //-- per-tenant overrides of the platform limits; unset = platform default
    @Column({ description: "Max agents override" })
    maxAgents?: number;

    @Column({ description: "Max computers override" })
    maxComputers?: number;

    @Column({ description: "Requests per minute per agent override" })
    requestsPerMinPerAgent?: number;

    //-- platform tokens (docs/platform-tokens-billing-plan.md): the company's LiteLLM team is its id
    @Column({ description: "The company's team exists on the platform LiteLLM", isTimestamp: true })
    litellmTeamAt?: number;

    @Column({ description: "Mana bought: the sum of paid purchases (1,000 mana = $1)" })
    manaBought?: number;

    @Column({ description: "Mana used, from the LiteLLM team's spend" })
    manaUsed?: number;

    @Column({ description: "When manaUsed was read from LiteLLM", isTimestamp: true })
    manaUsedAt?: number;

    //-- the buyer on the company's VAT e-invoices, set by the tenant owner; unset = the company name, no tax code
    @Column({ description: "Legal name on VAT invoices", textLength: 256 })
    invoiceName?: string;

    @Column({ description: "Address on VAT invoices", textLength: 512 })
    invoiceAddress?: string;

    @Column({ description: "Tax code on VAT invoices", textLength: 16 })
    invoiceTaxCode?: string;
}
