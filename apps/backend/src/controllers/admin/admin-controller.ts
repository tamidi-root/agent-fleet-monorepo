import { IdParam } from "@clairejs/core";
import { AbstractDbAdapter, type ITransaction, PropagationMode, Transactional } from "@clairejs/orm";
import {
    AbstractHttpController,
    ApiResponse,
    Body,
    Controller,
    Del,
    Get,
    type HttpRequest,
    Params,
    Post,
    Put,
    Raw,
    ResponseBuilder,
} from "@clairejs/server";

import {
    AdminOverview,
    DEFAULT_INVOICE_BILL_LINE,
    DEFAULT_INVOICE_MANA_LINE,
    DEFAULT_QUOTE_RATIO,
    DEFAULT_VAT_RATE,
    AdminSettings,
    KNOWLEDGE_LIMIT_DEFAULTS,
    AdminSkillCatalog,
    AdminSkillDetail,
    AdminSkillVersionDetail,
    AdminTenantDetail,
    AdminTenantList,
    AdminVersionRef,
    CreateSkillBody,
    PRICE_PER_COMPUTER_MONTH_CENTS,
    PRICE_PER_MEMBER_MONTH_CENTS,
    AdminRoleSkills,
    RoleDefault,
    RoleParam,
    SaveSkillPackBody,
    SKILL_DESCRIPTION_MAX,
    SaveSkillVersionBody,
    SECRETARIES_PER_TENANT,
    Skill,
    SkillPack,
    SkillVersion,
    SkillVersionParam,
    TenantBillParam,
    SkillVersionStatus,
    SuccessResponse,
    SuspendTenantBody,
    type SystemSetting,
    Tenant,
    UpdateAdminSettingsBody,
    UpdateSkillBody,
    UpdateTenantLimitsBody,
} from "common";

import { AdminSkillService } from "../../services/admin-skill-service";
import { AdminTenantService } from "../../services/admin-tenant-service";
import { BillService } from "../../services/bill-service";
import { SessionService } from "../../services/session-service";
import { SystemSettingService } from "../../services/system-setting-service";
import { Errors } from "../../utils/errors";
import { AdminRequired } from "../security/admin-auth";
import { SignalsConfig } from "../../helpers/realtime-emits";

//-- the orm clears a field when it is written as null
type Clearable<T> = { [K in keyof T]?: T[K] | null };
const clearable = <T,>(update: Clearable<T>) => update as Partial<T>;

const SKILL_ID = /^[a-z0-9]+(-[a-z0-9]+)*$/;

const trimmed = (value?: string) => value?.trim() || undefined;

//-- Platform admin: tenant accounts and counts, the skill catalog, system settings (design notes §14a).
//-- Nothing here reads or acts on a tenant's agents, computers, projects, memory or messages, except the agents'
//-- skill refs: counted for the catalog, backfilled when a skill becomes required for a role, and moved to the new
//-- version when a required skill publishes one (hotfix).
@Controller({ mount: "/admin" })
export class AdminController extends AbstractHttpController {
    constructor(
        protected readonly db: AbstractDbAdapter,
        private readonly tenants: AdminTenantService,
        private readonly skills: AdminSkillService,
        private readonly systemSettingService: SystemSettingService,
        private readonly bills: BillService,
        private readonly sessions: SessionService,
    ) {
        super(db);
    }

    @AdminRequired()
    @Get("/overview")
    @ApiResponse(AdminOverview)
    async getOverview(@Raw() _req: HttpRequest) {
        return ResponseBuilder.json(await this.tenants.getOverview()).get();
    }

    //-- tenants

    @AdminRequired()
    @Get("/tenants")
    @ApiResponse(AdminTenantList)
    async listTenants(@Raw() _req: HttpRequest) {
        const response: AdminTenantList = { tenants: await this.tenants.listTenants() };
        return ResponseBuilder.json(response).get();
    }

    @AdminRequired()
    @Get("/tenants/:id")
    @ApiResponse(AdminTenantDetail)
    async getTenant(@Raw() _req: HttpRequest, @Params() { id }: IdParam) {
        return ResponseBuilder.json(await this.tenants.getDetail(id)).get();
    }

    @AdminRequired()
    @Put("/tenants/:id/limits")
    @ApiResponse(AdminTenantDetail)
    async updateTenantLimits(@Raw() _req: HttpRequest, @Params() { id }: IdParam, @Body() body: UpdateTenantLimitsBody) {
        const tenant = await this.tenants.requireTenant(id);
        await this.db.use(Tenant).updateById(
            tenant.id,
            clearable<Tenant>({
                maxAgents: body.maxAgents ?? null,
                maxComputers: body.maxComputers ?? null,
                requestsPerMinPerAgent: body.requestsPerMinPerAgent ?? null,
            }),
        );
        return ResponseBuilder.json(await this.tenants.getDetail(tenant.id)).get();
    }

    @AdminRequired()
    @Put("/tenants/:id/suspension")
    @ApiResponse(AdminTenantDetail)
    async setTenantSuspended(@Raw() _req: HttpRequest, @Params() { id }: IdParam, @Body() body: SuspendTenantBody) {
        const tenant = await this.tenants.requireTenant(id);
        await this.db.use(Tenant).updateById(tenant.id, { suspended: body.suspended });
        return ResponseBuilder.json(await this.tenants.getDetail(tenant.id)).get();
    }

    //-- a transfer the payment service didn't match to the bill (wrong memo or amount): the same as a paid
    //-- webhook (VAT invoice, restriction lifted when nothing else is overdue)
    @AdminRequired()
    @Post("/tenants/:id/bills/:billId/mark-paid")
    @ApiResponse(AdminTenantDetail)
    async markBillPaid(@Raw() req: HttpRequest, @Params() { id, billId }: TenantBillParam) {
        const tenant = await this.tenants.requireTenant(id);
        await this.bills.markPaid(String(tenant.id), billId, this.sessions.getAdminFromRequest(req).email!);
        return ResponseBuilder.json(await this.tenants.getDetail(tenant.id)).get();
    }

    //-- skill catalog

    @AdminRequired()
    @Get("/skills")
    @ApiResponse(AdminSkillCatalog)
    async getSkillCatalog(@Raw() _req: HttpRequest) {
        return ResponseBuilder.json(await this.skills.getCatalog()).get();
    }

    //-- a new catalog skill starts as a v1 draft; it reaches the catalog when v1 is published
    @AdminRequired()
    @Post("/skills")
    @Transactional(PropagationMode.CREATE_NEW)
    @ApiResponse(AdminVersionRef)
    async createSkill(@Raw() _req: HttpRequest, @Body() body: CreateSkillBody) {
        const skillId = body.skillId.trim().toLowerCase();
        const displayName = body.displayName.trim();

        if (!SKILL_ID.test(skillId)) {
            throw Errors.BAD_USER_INPUT("Skill id: lowercase letters, digits and dashes");
        }
        if (!displayName) {
            throw Errors.BAD_USER_INPUT("Display name is required");
        }
        const description = body.description.trim();
        if (!description) {
            throw Errors.BAD_USER_INPUT("Description is required: what the skill does, in one short line");
        }
        if (!body.instructions.trim()) {
            throw Errors.BAD_USER_INPUT("Instructions are required");
        }

        const tx = await this.getCurrentTransaction();
        if (await this.db.use(Skill, tx).getOne({ _eq: { skillId } }, { projection: ["id"] })) {
            throw Errors.SKILL_EXISTS();
        }

        await this.db.use(Skill, tx).createOne({ skillId, displayName, description });
        await this.db.use(SkillVersion, tx).createOne({
            skillId,
            version: 1,
            status: SkillVersionStatus.DRAFT,
            instructions: body.instructions,
        });

        const response: AdminVersionRef = { skillId, version: 1 };
        return ResponseBuilder.json(response).get();
    }

    //-- one role's skills: required ones (published platform skills) and the packs ticked by default on hire
    @AdminRequired()
    @Put("/role-defaults/:role")
    @SignalsConfig("everyone")
    @Transactional(PropagationMode.CREATE_NEW)
    @ApiResponse(AdminSkillCatalog)
    async saveRoleSkills(@Raw() _req: HttpRequest, @Params() { role }: RoleParam, @Body() body: AdminRoleSkills) {
        const tx = await this.getCurrentTransaction();
        const published = await this.publishedSkills(tx);
        const known = new Set(published.map((skill) => skill.skillId));
        const currentVersions = new Map(published.map((skill) => [skill.skillId, skill.currentVersion || 1]));
        const packIds = (await this.db.use(SkillPack, tx).getRecords({}, { projection: ["id"] })).map((pack) => pack.id);

        const requiredSkillIds = [...new Set(body.requiredSkillIds)].filter((skillId) => known.has(skillId));
        const suggestedPackIds = [...new Set(body.suggestedPackIds)].filter((id) => packIds.includes(id));

        const existing = await this.db.use(RoleDefault, tx).getOne({ _eq: { role } }, { projection: ["id"] });
        if (existing) {
            await this.db.use(RoleDefault, tx).updateById(existing.id, { requiredSkillIds, suggestedPackIds });
        } else {
            await this.db.use(RoleDefault, tx).createOne({ role, requiredSkillIds, suggestedPackIds });
        }

        //-- existing agents of the role get the required skills they don't have yet
        await this.skills.backfillRequiredSkills(role, requiredSkillIds, currentVersions, tx);

        return ResponseBuilder.json(await this.skills.getCatalog(tx)).get();
    }

    @AdminRequired()
    @Get("/skills/:id")
    @ApiResponse(AdminSkillDetail)
    async getSkill(@Raw() _req: HttpRequest, @Params() { id }: IdParam) {
        return ResponseBuilder.json(await this.skills.getDetail(id)).get();
    }

    //-- name and description apply to every version
    @AdminRequired()
    @Put("/skills/:id")
    @ApiResponse(AdminSkillDetail)
    async updateSkill(@Raw() _req: HttpRequest, @Params() { id }: IdParam, @Body() body: UpdateSkillBody) {
        const skill = await this.skills.requireSkill(id);
        const displayName = body.displayName.trim();

        if (!displayName) {
            throw Errors.BAD_USER_INPUT("Display name is required");
        }
        const description = body.description.trim();
        if (!description) {
            throw Errors.BAD_USER_INPUT("Description is required: what the skill does, in one short line");
        }

        await this.db.use(Skill).updateById(skill.id, { displayName, description });
        return ResponseBuilder.json(await this.skills.getDetail(id)).get();
    }

    private async publishedSkills(tx: ITransaction) {
        return await this.db
            .use(Skill, tx)
            .getRecords({ _and: [{ _neq: { removed: true } }, { _gte: { currentVersion: 1 } }, { _eq: { tenantId: undefined } }] }, { projection: ["skillId", "currentVersion"] });
    }

    //-- a pack's name (unique, any case), description and published skills
    private async packFields(body: SaveSkillPackBody, tx: ITransaction, id?: string) {
        const name = body.name.trim();
        if (!name) {
            throw Errors.BAD_USER_INPUT("The pack needs a name");
        }
        const others = await this.db.use(SkillPack, tx).getRecords({}, { projection: ["id", "name"] });
        if (others.some((pack) => pack.id !== id && pack.name.toLowerCase() === name.toLowerCase())) {
            throw Errors.BAD_USER_INPUT(`A pack is already named ${name}`);
        }
        const known = new Set((await this.publishedSkills(tx)).map((skill) => skill.skillId));
        const skillIds = [...new Set(body.skillIds)].filter((skillId) => known.has(skillId));
        if (!skillIds.length) {
            throw Errors.BAD_USER_INPUT("The pack needs at least one published skill");
        }
        const description = body.description?.trim().slice(0, SKILL_DESCRIPTION_MAX);
        return { name, description: description || undefined, skillIds };
    }

    @AdminRequired()
    @Post("/skill-packs")
    @Transactional(PropagationMode.CREATE_NEW)
    @ApiResponse(AdminSkillCatalog)
    async createSkillPack(@Raw() _req: HttpRequest, @Body() body: SaveSkillPackBody) {
        const tx = await this.getCurrentTransaction();
        await this.db.use(SkillPack, tx).createOne(await this.packFields(body, tx));
        return ResponseBuilder.json(await this.skills.getCatalog(tx)).get();
    }

    @AdminRequired()
    @Put("/skill-packs/:id")
    @Transactional(PropagationMode.CREATE_NEW)
    @ApiResponse(AdminSkillCatalog)
    async updateSkillPack(@Raw() _req: HttpRequest, @Params() { id }: IdParam, @Body() body: SaveSkillPackBody) {
        const tx = await this.getCurrentTransaction();
        await this.requirePack(id, tx);
        const fields = await this.packFields(body, tx, id);
        await this.db.use(SkillPack, tx).updateById(id, clearable<SkillPack>({ ...fields, description: fields.description ?? null }));
        return ResponseBuilder.json(await this.skills.getCatalog(tx)).get();
    }

    //-- the pack also leaves every role's suggested packs; agents keep the skills they got through it
    @AdminRequired()
    @Del("/skill-packs/:id")
    @Transactional(PropagationMode.CREATE_NEW)
    @ApiResponse(AdminSkillCatalog)
    async removeSkillPack(@Raw() _req: HttpRequest, @Params() { id }: IdParam) {
        const tx = await this.getCurrentTransaction();
        await this.requirePack(id, tx);
        await this.db.use(SkillPack, tx).deleteById(id);
        for (const entry of await this.db.use(RoleDefault, tx).getRecords({})) {
            if (entry.suggestedPackIds?.includes(id)) {
                await this.db.use(RoleDefault, tx).updateById(entry.id, { suggestedPackIds: entry.suggestedPackIds.filter((packId) => packId !== id) });
            }
        }
        return ResponseBuilder.json(await this.skills.getCatalog(tx)).get();
    }

    private async requirePack(id: string, tx: ITransaction) {
        const pack = await this.db
            .use(SkillPack, tx)
            .getById(id)
            .catch(() => undefined);
        if (!pack) {
            throw Errors.NOT_FOUND("Pack not found");
        }
        return pack;
    }

    //-- only while no agent has any version of it; soft delete, and the skill leaves every role's lists
    @AdminRequired()
    @Del("/skills/:id")
    @Transactional(PropagationMode.CREATE_NEW)
    @ApiResponse(SuccessResponse)
    async removeSkill(@Raw() _req: HttpRequest, @Params() { id }: IdParam) {
        const tx = await this.getCurrentTransaction();
        const skill = await this.skills.requireSkill(id, tx);

        const agents = await this.skills.countAgentsUsing(skill.skillId);
        if (agents) {
            throw Errors.SKILL_IN_USE(`${skill.skillId} is used by ${agents} agent${agents === 1 ? "" : "s"}`);
        }

        await this.db.use(Skill, tx).updateById(skill.id, { removed: true });

        for (const entry of await this.db.use(RoleDefault, tx).getRecords({})) {
            if (entry.requiredSkillIds?.includes(skill.skillId)) {
                await this.db.use(RoleDefault, tx).updateById(entry.id, { requiredSkillIds: entry.requiredSkillIds.filter((skillId) => skillId !== skill.skillId) });
            }
        }
        for (const pack of await this.db.use(SkillPack, tx).getRecords({})) {
            if (pack.skillIds?.includes(skill.skillId)) {
                await this.db.use(SkillPack, tx).updateById(pack.id, { skillIds: pack.skillIds.filter((skillId) => skillId !== skill.skillId) });
            }
        }

        const response: SuccessResponse = { success: true };
        return ResponseBuilder.json(response).get();
    }

    //-- one draft at a time: returns the open draft, or starts one from the current version
    @AdminRequired()
    @Post("/skills/:id/versions")
    @Transactional(PropagationMode.CREATE_NEW)
    @ApiResponse(AdminVersionRef)
    async openDraft(@Raw() _req: HttpRequest, @Params() { id }: IdParam) {
        const tx = await this.getCurrentTransaction();
        const skill = await this.skills.requireSkill(id, tx);
        const draft = await this.db.use(SkillVersion, tx).getOne({ _eq: { skillId: skill.skillId, status: SkillVersionStatus.DRAFT } });

        if (draft) {
            const response: AdminVersionRef = { skillId: skill.skillId, version: draft.version };
            return ResponseBuilder.json(response).get();
        }

        const [latest] = await this.db
            .use(SkillVersion, tx)
            .getRecords({ _eq: { skillId: skill.skillId } }, { projection: ["version"], order: [{ version: "desc" }], limit: 1 });
        const base = skill.currentVersion
            ? await this.db.use(SkillVersion, tx).getOne({ _eq: { skillId: skill.skillId, version: skill.currentVersion } })
            : undefined;
        const version = (latest?.version || 0) + 1;

        await this.db.use(SkillVersion, tx).createOne({
            skillId: skill.skillId,
            version,
            status: SkillVersionStatus.DRAFT,
            instructions: base?.instructions,
            basedOnVersion: base?.version,
        });

        const response: AdminVersionRef = { skillId: skill.skillId, version };
        return ResponseBuilder.json(response).get();
    }

    @AdminRequired()
    @Get("/skills/:id/versions/:version")
    @ApiResponse(AdminSkillVersionDetail)
    async getVersion(@Raw() _req: HttpRequest, @Params() { id, version }: SkillVersionParam) {
        return ResponseBuilder.json(await this.skills.getVersionDetail(id, Number(version))).get();
    }

    //-- published versions are immutable
    @AdminRequired()
    @Put("/skills/:id/versions/:version")
    @ApiResponse(AdminSkillVersionDetail)
    async saveDraft(@Raw() _req: HttpRequest, @Params() { id, version }: SkillVersionParam, @Body() body: SaveSkillVersionBody) {
        await this.skills.requireSkill(id);
        const record = await this.requireDraft(id, Number(version));

        await this.db
            .use(SkillVersion)
            .updateById(record.id, clearable<SkillVersion>({ instructions: body.instructions ?? null, changeNote: trimmed(body.changeNote) ?? null }));
        return ResponseBuilder.json(await this.skills.getVersionDetail(id, record.version)).get();
    }

    //-- the draft becomes current; agents decide when to move, except for a skill some role requires: that is a
    //-- platform hotfix and every agent with the skill moves now
    @AdminRequired()
    @Post("/skills/:id/versions/:version/publish")
    @SignalsConfig("everyone")
    @Transactional(PropagationMode.CREATE_NEW)
    @ApiResponse(AdminVersionRef)
    async publish(@Raw() _req: HttpRequest, @Params() { id, version }: SkillVersionParam, @Body() body: SaveSkillVersionBody) {
        const tx = await this.getCurrentTransaction();
        const skill = await this.skills.requireSkill(id, tx);
        const record = await this.requireDraft(id, Number(version), tx);
        const instructions = body.instructions?.trim() ? body.instructions : undefined;
        const changeNote = trimmed(body.changeNote);

        if (!instructions) {
            throw Errors.BAD_USER_INPUT("Instructions are required");
        }
        if (!changeNote) {
            throw Errors.BAD_USER_INPUT("A change note is required");
        }

        //-- the published draft becomes the current version; older versions keep their status
        await this.db
            .use(SkillVersion, tx)
            .updateById(record.id, { instructions, changeNote, status: SkillVersionStatus.PUBLISHED, publishedAt: Date.now() });
        await this.db.use(Skill, tx).updateById(skill.id, { currentVersion: record.version });
        //-- required: every agent moves (a hotfix); otherwise those with auto-update on
        const movedAgents = (await this.skills.hotfixRequiredSkill(skill.skillId, record.version, tx)) || (await this.skills.rolloutVersion(skill.skillId, record.version, undefined, tx));

        const response: AdminVersionRef = { skillId: skill.skillId, version: record.version, movedAgents };
        return ResponseBuilder.json(response).get();
    }

    //-- a draft was never published, so no agent has it; the skill keeps a published version (a never-published skill
    //-- is removed instead)
    @AdminRequired()
    @Del("/skills/:id/versions/:version")
    @ApiResponse(AdminSkillDetail)
    async deleteDraft(@Raw() _req: HttpRequest, @Params() { id, version }: SkillVersionParam) {
        const skill = await this.skills.requireSkill(id);
        const record = await this.requireDraft(id, Number(version));

        if (!skill.currentVersion) {
            throw Errors.BAD_USER_INPUT("The skill has no published version: remove the skill instead");
        }

        await this.db.use(SkillVersion).deleteById(record.id);
        return ResponseBuilder.json(await this.skills.getDetail(id)).get();
    }

    //-- an older published version: still works; agents on it see that a newer version is available
    @AdminRequired()
    @Post("/skills/:id/versions/:version/deprecate")
    @ApiResponse(AdminSkillDetail)
    async deprecate(@Raw() _req: HttpRequest, @Params() { id, version }: SkillVersionParam) {
        const skill = await this.skills.requireSkill(id);
        const record = await this.skills.requireVersion(id, Number(version));

        if (record.status !== SkillVersionStatus.PUBLISHED) {
            throw Errors.BAD_USER_INPUT("Only a published version can be deprecated");
        }
        if (record.version === skill.currentVersion) {
            throw Errors.BAD_USER_INPUT("The current version can't be deprecated; publish a newer one first");
        }

        await this.db.use(SkillVersion).updateById(record.id, { status: SkillVersionStatus.DEPRECATED });
        return ResponseBuilder.json(await this.skills.getDetail(id)).get();
    }

    private async requireDraft(skillId: string, version: number, tx?: ITransaction) {
        const record = await this.skills.requireVersion(skillId, version, tx);
        if (record.status !== SkillVersionStatus.DRAFT) {
            throw Errors.BAD_USER_INPUT("Published versions can't be edited");
        }
        return record;
    }

    //-- system settings

    @AdminRequired()
    @Get("/settings")
    @ApiResponse(AdminSettings)
    async getSettings(@Raw() _req: HttpRequest) {
        return ResponseBuilder.json(this.toSettings(await this.systemSettingService.getSettings())).get();
    }

    @AdminRequired()
    @Put("/settings")
    @ApiResponse(AdminSettings)
    async updateSettings(@Raw() _req: HttpRequest, @Body() body: UpdateAdminSettingsBody) {
        const update: Partial<SystemSetting> = Object.fromEntries(
            Object.entries(body)
                .filter(([, value]) => value !== undefined && value !== null)
                .map(([key, value]) => [key, typeof value === "string" ? value.trim() : value]),
        );

        if (update.BILLING_EMAIL && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(update.BILLING_EMAIL)) {
            throw Errors.BAD_USER_INPUT("Billing email is not valid");
        }
        if (update.QUOTE_CURRENCY !== undefined) {
            update.QUOTE_CURRENCY = update.QUOTE_CURRENCY.toUpperCase();
            if (!/^[A-Z]{3}$/.test(update.QUOTE_CURRENCY)) {
                throw Errors.BAD_USER_INPUT("Quote currency: a 3-letter code, e.g. VND");
            }
        }
        if (update.QUOTE_RATIO !== undefined && !(Number.isInteger(update.QUOTE_RATIO) && update.QUOTE_RATIO >= 1)) {
            throw Errors.BAD_USER_INPUT("Quote ratio: a whole number, at least 1");
        }

        return ResponseBuilder.json(this.toSettings(await this.systemSettingService.saveSettings(update))).get();
    }

    private toSettings(settings?: SystemSetting): AdminSettings {
        return {
            PRICE_PER_MEMBER_CENTS: settings?.PRICE_PER_MEMBER_CENTS ?? PRICE_PER_MEMBER_MONTH_CENTS,
            PRICE_PER_COMPUTER_CENTS: settings?.PRICE_PER_COMPUTER_CENTS ?? PRICE_PER_COMPUTER_MONTH_CENTS,
            QUOTE_CURRENCY: settings?.QUOTE_CURRENCY || "VND",
            QUOTE_RATIO: settings?.QUOTE_RATIO ?? DEFAULT_QUOTE_RATIO,
            BILLING_EMAIL: settings?.BILLING_EMAIL || "",
            INVOICE_DAY: settings?.INVOICE_DAY ?? 1,
            VAT_RATE: settings?.VAT_RATE ?? DEFAULT_VAT_RATE,
            INVOICE_BUYER_NAME: settings?.INVOICE_BUYER_NAME || "",
            INVOICE_BILL_LINE: settings?.INVOICE_BILL_LINE || DEFAULT_INVOICE_BILL_LINE,
            INVOICE_MANA_LINE: settings?.INVOICE_MANA_LINE || DEFAULT_INVOICE_MANA_LINE,
            RATE_REQUESTS_PER_MIN_PER_AGENT: settings?.RATE_REQUESTS_PER_MIN_PER_AGENT ?? 60,
            RATE_TOKENS_PER_MIN_PER_TENANT: settings?.RATE_TOKENS_PER_MIN_PER_TENANT ?? 400000,
            RATE_CONCURRENT_TASKS_PER_AGENT: settings?.RATE_CONCURRENT_TASKS_PER_AGENT ?? 2,
            RATE_RELAY_MESSAGES_PER_MIN_PER_TENANT: settings?.RATE_RELAY_MESSAGES_PER_MIN_PER_TENANT ?? 120,
            MAX_AGENTS_PER_TENANT: settings?.MAX_AGENTS_PER_TENANT ?? 25,
            MAX_COMPUTERS_PER_TENANT: settings?.MAX_COMPUTERS_PER_TENANT ?? 10,
            SECRETARIES_PER_TENANT,
            KNOWLEDGE_PDF_MAX_BYTES: settings?.KNOWLEDGE_PDF_MAX_BYTES ?? KNOWLEDGE_LIMIT_DEFAULTS.KNOWLEDGE_PDF_MAX_BYTES,
            KNOWLEDGE_IMAGE_MAX_BYTES: settings?.KNOWLEDGE_IMAGE_MAX_BYTES ?? KNOWLEDGE_LIMIT_DEFAULTS.KNOWLEDGE_IMAGE_MAX_BYTES,
            KNOWLEDGE_TEXT_MAX_BYTES: settings?.KNOWLEDGE_TEXT_MAX_BYTES ?? KNOWLEDGE_LIMIT_DEFAULTS.KNOWLEDGE_TEXT_MAX_BYTES,
            KNOWLEDGE_XLSX_MAX_BYTES: settings?.KNOWLEDGE_XLSX_MAX_BYTES ?? KNOWLEDGE_LIMIT_DEFAULTS.KNOWLEDGE_XLSX_MAX_BYTES,
            KNOWLEDGE_XLSX_MAX_ROWS: settings?.KNOWLEDGE_XLSX_MAX_ROWS ?? KNOWLEDGE_LIMIT_DEFAULTS.KNOWLEDGE_XLSX_MAX_ROWS,
            KNOWLEDGE_XLSX_MAX_COLUMNS: settings?.KNOWLEDGE_XLSX_MAX_COLUMNS ?? KNOWLEDGE_LIMIT_DEFAULTS.KNOWLEDGE_XLSX_MAX_COLUMNS,
        };
    }
}
