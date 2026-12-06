import { Data, DataType, ElementDto, Enum, Field } from "@clairejs/core";

import { KNOWLEDGE_FILE_BYTES_CAP } from "../knowledge-files";
import { SkillVersionStatus } from "../models/skill";
import { BillState } from "./bill";
import { Role } from "../roles";

//-- a platform skill's description: one short line on what it does; agents see it when picking skills to load
export const SKILL_DESCRIPTION_MAX = 160;

//-- Platform admin DTOs. Tenant data stops at the account and counts (design notes §14a): no agent,
//-- computer or project names, statuses or contents ever appear here.

export enum AdminTenantStatus {
    ACTIVE = "ACTIVE",
    ONBOARDING = "ONBOARDING", //-- an agent has no computer yet, or there is no computer
    SUSPENDED = "SUSPENDED",
}

export enum AdminAttentionReason {
    NO_COMPUTER = "NO_COMPUTER",
    NO_AGENTS = "NO_AGENTS",
    SUSPENDED = "SUSPENDED",
}

//-- one billing period of a tenant, amounts in cents
@Data()
export class AdminBillingPeriod {
    @Field({ description: "First billed day", isRequired: true })
    start!: number;

    @Field({ description: "Last day of the period", isRequired: true })
    end!: number;

    @Field({ description: "The period starts on the company's create date", isRequired: true })
    fromCreateDate!: boolean;

    @Field({ isRequired: true })
    members!: number;

    @Field({ description: "Days members were active, summed over members", isRequired: true })
    memberDays!: number;

    @Field({ isRequired: true })
    memberCents!: number;

    @Field({ isRequired: true })
    computers!: number;

    @Field({ isRequired: true })
    computerDays!: number;

    @Field({ isRequired: true })
    computerCents!: number;

    @Field({ isRequired: true })
    totalCents!: number;

    @Field({ description: "When the invoice is issued", isRequired: true })
    issuesAt!: number;

    @Field({ description: "The running month: a projected estimate", isRequired: true })
    inProgress!: boolean;

    //-- an issued bill (unset for the running month)
    @Field({})
    billId?: string;

    @Field({})
    number?: number;

    @Field({ ...Enum(BillState) })
    state?: BillState;

    @Field({ description: "Platform storage over the free allowance" })
    storageCents?: number;

    @Field({})
    vatCents?: number;

    @Field({ description: "What the company transfers, in its currency" })
    totalQuote?: number;

    @Field({})
    currency?: string;

    @Field({})
    dueAt?: number;

    @Field({})
    paidAt?: number;
}

@Data()
export class AdminAttentionItem {
    @Field({ isRequired: true })
    id!: string;

    @Field({ isRequired: true })
    name!: string;

    @Field({ isRequired: true, ...Enum(AdminAttentionReason) })
    reason!: AdminAttentionReason;

    @Field({ description: "Agents without a computer", isRequired: true })
    count!: number;

    @Field({ isRequired: true })
    createdAt!: number;
}

@Data()
export class AdminOverview {
    @Field({ isRequired: true })
    tenants!: number;

    @Field({ isRequired: true })
    tenantsActive!: number;

    @Field({ isRequired: true })
    tenantsOnboarding!: number;

    @Field({ isRequired: true })
    tenantsSuspended!: number;

    @Field({ description: "Agents not deleted", isRequired: true })
    agents!: number;

    @Field({ description: "Agents with a computer", isRequired: true })
    agentsReady!: number;

    @Field({ isRequired: true })
    computers!: number;

    @Field({ isRequired: true })
    computersOnline!: number;

    @Field({ isRequired: true })
    computersOffline!: number;

    @Field({ description: "Start of the billed month", isRequired: true })
    month!: number;

    @Field({ description: "Projected billing this month, cents", isRequired: true })
    billingCents!: number;

    @Field({ description: "Tenants with a charge this month", isRequired: true })
    billingTenants!: number;

    @Field({ isRequired: true, ...ElementDto(AdminAttentionItem), vectorProps: { elementDataType: DataType.OBJECT } })
    attention!: AdminAttentionItem[];

    @Field({ description: "Tenants created this month", isRequired: true })
    newTenants!: number;

    @Field({ description: "Agents created this month", isRequired: true })
    agentsHired!: number;
}

@Data()
export class AdminTenantRow {
    @Field({ isRequired: true })
    id!: string;

    @Field({ isRequired: true })
    name!: string;

    @Field({ isRequired: true })
    ownerEmail!: string;

    @Field({ isRequired: true })
    createdAt!: number;

    @Field({ isRequired: true })
    agents!: number;

    @Field({ isRequired: true })
    agentsReady!: number;

    @Field({ isRequired: true })
    computers!: number;

    @Field({ isRequired: true, ...Enum(AdminTenantStatus) })
    status!: AdminTenantStatus;

    @Field({ description: "A bill is overdue: the company is read-only and its agents are stopped" })
    restricted?: boolean;
}

@Data()
export class AdminTenantList {
    @Field({ description: "Newest first", isRequired: true, ...ElementDto(AdminTenantRow), vectorProps: { elementDataType: DataType.OBJECT } })
    tenants!: AdminTenantRow[];
}

//-- per-tenant limits: the override (unset = platform default) and the platform default
@Data()
export class AdminTenantLimits {
    @Field({})
    maxAgents?: number;

    @Field({})
    maxComputers?: number;

    @Field({})
    requestsPerMinPerAgent?: number;

    @Field({ isRequired: true })
    defaultMaxAgents!: number;

    @Field({ isRequired: true })
    defaultMaxComputers!: number;

    @Field({ isRequired: true })
    defaultRequestsPerMinPerAgent!: number;
}

@Data()
export class AdminTenantDetail {
    @Field({ isRequired: true })
    id!: string;

    @Field({ isRequired: true })
    name!: string;

    @Field({ isRequired: true })
    ownerEmail!: string;

    @Field({ isRequired: true })
    createdAt!: number;

    @Field({ isRequired: true, ...Enum(AdminTenantStatus) })
    status!: AdminTenantStatus;

    @Field({ description: "Since when a bill has been overdue: the company is read-only and its agents are stopped" })
    restrictedAt?: number;

    @Field({ isRequired: true })
    agents!: number;

    @Field({ isRequired: true })
    computers!: number;

    @Field({ isRequired: true })
    projects!: number;

    @Field({ isRequired: true, ...ElementDto(AdminTenantLimits) })
    limits!: AdminTenantLimits;

    @Field({ description: "Running month first, then the issued bills, newest first", isRequired: true, ...ElementDto(AdminBillingPeriod), vectorProps: { elementDataType: DataType.OBJECT } })
    billing!: AdminBillingPeriod[];

    @Field({ isRequired: true })
    pricePerMemberCents!: number;

    @Field({ isRequired: true })
    pricePerComputerCents!: number;
}

//-- null clears the override (back to the platform default)
@Data()
export class UpdateTenantLimitsBody {
    @Field({ allowNull: true, rangeProps: { min: 0 } })
    maxAgents?: number | null;

    @Field({ allowNull: true, rangeProps: { min: 0 } })
    maxComputers?: number | null;

    @Field({ allowNull: true, rangeProps: { min: 1 } })
    requestsPerMinPerAgent?: number | null;
}

@Data()
export class TenantBillParam {
    @Field({ isRequired: true })
    id!: string;

    @Field({ isRequired: true })
    billId!: string;
}

@Data()
export class SuspendTenantBody {
    @Field({ isRequired: true })
    suspended!: boolean;
}

//-- skills

@Data()
export class AdminSkillRow {
    @Field({ isRequired: true })
    skillId!: string;

    @Field({ isRequired: true })
    displayName!: string;

    @Field({ description: "Unset until the first version is published" })
    currentVersion?: number;

    @Field({ description: "Version of the open draft, if any" })
    draftVersion?: number;

    @Field({ description: "Agents with any version of the skill", isRequired: true })
    agents!: number;

    @Field({ description: "Agents on a version older than the current one", isRequired: true })
    agentsOnOlder!: number;
}

@Data()
export class AdminSkillPack {
    @Field({ description: "Set by the server; empty for a new pack", isRequired: true, textLength: 64 })
    id!: string;

    @Field({ isRequired: true, textLength: 64 })
    name!: string;

    @Field({ textLength: SKILL_DESCRIPTION_MAX })
    description?: string;

    @Field({ description: "Optional skills of the role", isRequired: true, vectorProps: { elementDataType: DataType.STRING } })
    skillIds!: string[];
}

@Data()
export class AdminRoleSkills {
    @Field({ description: "Required skills", isRequired: true, vectorProps: { elementDataType: DataType.STRING } })
    requiredSkillIds!: string[];

    @Field({ description: "Optional skills the tenant owner may add", isRequired: true, vectorProps: { elementDataType: DataType.STRING } })
    optionalSkillIds!: string[];

    @Field({ isRequired: true, ...ElementDto(AdminSkillPack), vectorProps: { elementDataType: DataType.OBJECT } })
    packs!: AdminSkillPack[];
}

@Data()
export class AdminRoleDefault extends AdminRoleSkills {
    @Field({ isRequired: true, ...Enum(Role) })
    role!: Role;
}

@Data()
export class AdminSkillCatalog {
    @Field({ isRequired: true, ...ElementDto(AdminSkillRow), vectorProps: { elementDataType: DataType.OBJECT } })
    skills!: AdminSkillRow[];

    @Field({ isRequired: true, ...ElementDto(AdminRoleDefault), vectorProps: { elementDataType: DataType.OBJECT } })
    roleDefaults!: AdminRoleDefault[];
}


@Data()
export class CreateSkillBody {
    @Field({ description: "Skill id, lowercase letters, digits and dashes", isRequired: true, textLength: 64 })
    skillId!: string;

    @Field({ isRequired: true, textLength: 128 })
    displayName!: string;

    @Field({ description: "What it does, one short line", isRequired: true, textLength: SKILL_DESCRIPTION_MAX })
    description!: string;

    @Field({ description: "SKILL.md of the v1 draft", isRequired: true, textLength: 65536 })
    instructions!: string;
}

@Data()
export class UpdateSkillBody {
    @Field({ isRequired: true, textLength: 128 })
    displayName!: string;

    @Field({ description: "What it does, one short line", isRequired: true, textLength: SKILL_DESCRIPTION_MAX })
    description!: string;
}

@Data()
export class AdminVersionRef {
    @Field({ isRequired: true })
    skillId!: string;

    @Field({ isRequired: true })
    version!: number;

    @Field({ description: "On publish of a skill some role requires: agents moved to this version (hotfix)" })
    movedAgents?: number;
}

@Data()
export class RoleParam {
    @Field({ isRequired: true, ...Enum(Role) })
    role!: Role;
}

@Data()
export class SkillVersionParam {
    @Field({ isRequired: true })
    id!: string;

    @Field({ isRequired: true })
    version!: string;
}

@Data()
export class AdminSkillVersionRow {
    @Field({ isRequired: true })
    version!: number;

    @Field({ isRequired: true, ...Enum(SkillVersionStatus) })
    status!: SkillVersionStatus;

    @Field({})
    publishedAt?: number;

    @Field({})
    changeNote?: string;

    @Field({ isRequired: true })
    agents!: number;

    @Field({ isRequired: true })
    tenants!: number;
}

@Data()
export class AdminSkillDetail {
    @Field({ isRequired: true })
    skillId!: string;

    @Field({ isRequired: true })
    displayName!: string;

    @Field({})
    description?: string;

    @Field({})
    currentVersion?: number;

    @Field({ description: "Roles that always have this skill", isRequired: true, vectorProps: { elementDataType: DataType.STRING } })
    requiredFor!: string[];

    @Field({ description: "Roles the tenant owner may add it to", isRequired: true, vectorProps: { elementDataType: DataType.STRING } })
    optionalFor!: string[];

    @Field({ description: "Agents with any version", isRequired: true })
    agents!: number;

    @Field({ description: "Agents on an older version with auto-update skills off", isRequired: true })
    olderAutoUpdateOff!: number;

    @Field({ description: "Newest first", isRequired: true, ...ElementDto(AdminSkillVersionRow), vectorProps: { elementDataType: DataType.OBJECT } })
    versions!: AdminSkillVersionRow[];
}

@Data()
export class AdminSkillVersionDetail {
    @Field({ isRequired: true })
    skillId!: string;

    @Field({ isRequired: true })
    version!: number;

    @Field({ isRequired: true, ...Enum(SkillVersionStatus) })
    status!: SkillVersionStatus;

    @Field({})
    instructions?: string;

    @Field({})
    changeNote?: string;

    @Field({})
    basedOnVersion?: number;

    @Field({ description: "Instructions of the version this one started from" })
    baseInstructions?: string;

    @Field({})
    publishedAt?: number;

    @Field({})
    currentVersion?: number;

    @Field({ description: "Roles that require the skill: publishing moves every agent with it", isRequired: true, vectorProps: { elementDataType: DataType.STRING } })
    requiredFor!: string[];

    @Field({ description: "Agents with the skill and auto-update skills on", isRequired: true })
    autoUpdateOn!: number;

    @Field({ description: "Agents with the skill and auto-update skills off", isRequired: true })
    autoUpdateOff!: number;
}

@Data()
export class SaveSkillVersionBody {
    @Field({ textLength: 65536 })
    instructions?: string;

    @Field({ textLength: 512 })
    changeNote?: string;
}

//-- system settings (SystemSetting without ADMIN_EMAIL)

@Data()
export class AdminSettings {
    @Field({ isRequired: true })
    PRICE_PER_MEMBER_CENTS!: number;

    @Field({ isRequired: true })
    PRICE_PER_COMPUTER_CENTS!: number;

    @Field({ isRequired: true })
    QUOTE_CURRENCY!: string;

    @Field({ isRequired: true })
    QUOTE_RATIO!: number;

    @Field({ isRequired: true })
    BILLING_EMAIL!: string;

    @Field({ isRequired: true })
    INVOICE_DAY!: number;

    @Field({ description: "Percent", isRequired: true, floating: true })
    VAT_RATE!: number;

    @Field({ description: "Buyer name on invoices of tenants without invoice info", isRequired: true })
    INVOICE_BUYER_NAME!: string;

    @Field({ description: "Monthly bill line item, followed by MM/YYYY", isRequired: true })
    INVOICE_BILL_LINE!: string;

    @Field({ description: "AI credit pack line item, followed by its price", isRequired: true })
    INVOICE_MANA_LINE!: string;

    @Field({ isRequired: true })
    RATE_REQUESTS_PER_MIN_PER_AGENT!: number;

    @Field({ isRequired: true })
    RATE_TOKENS_PER_MIN_PER_TENANT!: number;

    @Field({ isRequired: true })
    RATE_CONCURRENT_TASKS_PER_AGENT!: number;

    @Field({ isRequired: true })
    RATE_RELAY_MESSAGES_PER_MIN_PER_TENANT!: number;

    @Field({ isRequired: true })
    MAX_AGENTS_PER_TENANT!: number;

    @Field({ isRequired: true })
    MAX_COMPUTERS_PER_TENANT!: number;

    @Field({ description: "Fixed in code", isRequired: true })
    SECRETARIES_PER_TENANT!: number;

    //-- knowledge files (docs/shared-memory-plan.md, "Knowledge files")
    @Field({ isRequired: true })
    KNOWLEDGE_PDF_MAX_BYTES!: number;

    @Field({ isRequired: true })
    KNOWLEDGE_IMAGE_MAX_BYTES!: number;

    @Field({ isRequired: true })
    KNOWLEDGE_TEXT_MAX_BYTES!: number;

    @Field({ isRequired: true })
    KNOWLEDGE_XLSX_MAX_BYTES!: number;

    @Field({ isRequired: true })
    KNOWLEDGE_XLSX_MAX_ROWS!: number;

    @Field({ isRequired: true })
    KNOWLEDGE_XLSX_MAX_COLUMNS!: number;
}

//-- one panel at a time: only the fields sent are saved
@Data()
export class UpdateAdminSettingsBody {
    @Field({ rangeProps: { min: 0 } })
    PRICE_PER_MEMBER_CENTS?: number;

    @Field({ rangeProps: { min: 0 } })
    PRICE_PER_COMPUTER_CENTS?: number;

    @Field({ textLength: 3 })
    QUOTE_CURRENCY?: string;

    @Field({ rangeProps: { min: 1 } })
    QUOTE_RATIO?: number;

    @Field({ textLength: 256 })
    BILLING_EMAIL?: string;

    @Field({ rangeProps: { min: 1, max: 28 } })
    INVOICE_DAY?: number;

    @Field({ rangeProps: { min: 0, max: 100 }, floating: true })
    VAT_RATE?: number;

    @Field({ textLength: 256 })
    INVOICE_BUYER_NAME?: string;

    @Field({ textLength: 256 })
    INVOICE_BILL_LINE?: string;

    @Field({ textLength: 256 })
    INVOICE_MANA_LINE?: string;

    @Field({ rangeProps: { min: 1 } })
    RATE_REQUESTS_PER_MIN_PER_AGENT?: number;

    @Field({ rangeProps: { min: 1 } })
    RATE_TOKENS_PER_MIN_PER_TENANT?: number;

    @Field({ rangeProps: { min: 1 } })
    RATE_CONCURRENT_TASKS_PER_AGENT?: number;

    @Field({ rangeProps: { min: 1 } })
    RATE_RELAY_MESSAGES_PER_MIN_PER_TENANT?: number;

    @Field({ rangeProps: { min: 1 } })
    MAX_AGENTS_PER_TENANT?: number;

    @Field({ rangeProps: { min: 1 } })
    MAX_COMPUTERS_PER_TENANT?: number;

    //-- a file is processed whole on an agent's computer: at most 50 MB, 100,000 rows, 1,000 columns
    @Field({ rangeProps: { min: 1, max: KNOWLEDGE_FILE_BYTES_CAP } })
    KNOWLEDGE_PDF_MAX_BYTES?: number;

    @Field({ rangeProps: { min: 1, max: KNOWLEDGE_FILE_BYTES_CAP } })
    KNOWLEDGE_IMAGE_MAX_BYTES?: number;

    @Field({ rangeProps: { min: 1, max: KNOWLEDGE_FILE_BYTES_CAP } })
    KNOWLEDGE_TEXT_MAX_BYTES?: number;

    @Field({ rangeProps: { min: 1, max: KNOWLEDGE_FILE_BYTES_CAP } })
    KNOWLEDGE_XLSX_MAX_BYTES?: number;

    @Field({ rangeProps: { min: 1, max: 100_000 } })
    KNOWLEDGE_XLSX_MAX_ROWS?: number;

    @Field({ rangeProps: { min: 1, max: 1000 } })
    KNOWLEDGE_XLSX_MAX_COLUMNS?: number;
}
