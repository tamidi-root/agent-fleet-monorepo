import { AbstractDbAdapter, type ITransaction, PropagationMode, Transactional } from "@clairejs/orm";
import { Emits, SignalsConfig } from "../helpers/realtime-emits";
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

import { IdParam } from "@clairejs/core";

import {
    AddComputerBody,
    AddComputerResponse,
    AI_KEY_MASK_PATTERN,
    AI_KEY_PREFIX,
    AiProvider,
    AiProviderParams,
    AiProviderStatus,
    AiProviderType,
    CompanySettings,
    ComputerList,
    ConnectAwsResponse,
    MemoryTestResponse,
    SaveAiProviderBody,
    SaveBudgetBody,
    SaveEmbeddingBody,
    SaveMemoryBody,
    SaveProviderOrderBody,
    PlatformModelKind,
    SettingsAi,
    SettingsMemory,
    Tenant,
    RealtimeEventType,
} from "common";

import { ActivityService } from "../services/activity-service";
import { CompanySettingsService, DEFAULT_MODELS } from "../services/company-settings-service";
import { PlatformCatalogService } from "../services/platform-catalog-service";
import { ComputerService } from "../services/computer-service";
import { MemoryService } from "../services/memory-service";
import { PlatformTokenService } from "../services/platform-token-service";
import { TenantService } from "../services/tenant-service";
import { Errors } from "../utils/errors";

const PROVIDER_NAMES: Record<AiProviderType, string> = {
    [AiProviderType.ANTHROPIC]: "Anthropic",
    [AiProviderType.OPENAI]: "OpenAI",
    [AiProviderType.GEMINI]: "Google Gemini",
    [AiProviderType.LITELLM]: "LiteLLM proxy",
    [AiProviderType.PLATFORM]: "Platform tokens",
};

const MODEL_PATTERN = /^[A-Za-z0-9._:/@-]{1,128}$/;
const MAX_MODELS = 50;
const MAX_CENTS = 100_000_000;

const trimmed = (value?: string) => value?.trim() || undefined;

@Controller()
export class CompanySettingsController extends AbstractHttpController {
    constructor(
        protected readonly db: AbstractDbAdapter,
        private readonly tenantService: TenantService,
        private readonly settingsService: CompanySettingsService,
        private readonly activityService: ActivityService,
        private readonly computerService: ComputerService,
        private readonly memoryService: MemoryService,
        private readonly platformTokens: PlatformTokenService,
        private readonly catalog: PlatformCatalogService,
    ) {
        super(db);
    }

    //-- every section at once
    @Get("/company-settings")
    @ApiResponse(CompanySettings)
    async getSettings(@Raw() req: HttpRequest) {
        const { tenant } = await this.tenantService.requireMember(req);

        const [computers, ai, memory] = await Promise.all([
            this.computerService.list(tenant.id),
            this.settingsService.getAi(tenant),
            this.memoryService.getSettings(tenant),
        ]);

        const response: CompanySettings = { computers: { computers }, ai, memory };

        return ResponseBuilder.json(response).get();
    }

    //-- computers (docs/computer-registration.md): polled live by Settings → Computers

    @Get("/company-settings/computers")
    @ApiResponse(ComputerList)
    async listComputers(@Raw() req: HttpRequest) {
        const { tenant } = await this.tenantService.requireMember(req);
        const response: ComputerList = { computers: await this.computerService.list(tenant.id) };
        return ResponseBuilder.json(response).get();
    }

    //-- Add computer: the name is checked here; the single-use registration token is in the response, once
    @Post("/company-settings/computers")
    @Emits([RealtimeEventType.COMPUTERS])
    @Transactional(PropagationMode.CREATE_NEW)
    @ApiResponse(AddComputerResponse)
    async addComputer(@Raw() req: HttpRequest, @Body() body: AddComputerBody) {
        const { user, tenant } = await this.tenantService.requireMember(req);
        const tx = await this.getCurrentTransaction();
        return ResponseBuilder.json(await this.computerService.add(tenant, user, body.name, tx)).get();
    }

    @Post("/company-settings/computers/:id/cancel")
    @Emits([RealtimeEventType.COMPUTERS])
    @Transactional(PropagationMode.CREATE_NEW)
    @ApiResponse(ComputerList)
    async cancelComputer(@Raw() req: HttpRequest, @Params() { id }: IdParam) {
        const { user, tenant } = await this.tenantService.requireMember(req);
        const tx = await this.getCurrentTransaction();
        await this.computerService.cancel(tenant.id, user, id, tx);
        const response: ComputerList = { computers: await this.computerService.list(tenant.id, tx) };
        return ResponseBuilder.json(response).get();
    }

    //-- refused while an agent uses the computer; the machine cleans up when it next connects
    @Del("/company-settings/computers/:id")
    @Emits([RealtimeEventType.COMPUTERS])
    @Transactional(PropagationMode.CREATE_NEW)
    @ApiResponse(ComputerList)
    async removeComputer(@Raw() req: HttpRequest, @Params() { id }: IdParam) {
        const { user, tenant } = await this.tenantService.requireMember(req);
        const tx = await this.getCurrentTransaction();
        await this.computerService.remove(tenant.id, user, id, tx);
        const response: ComputerList = { computers: await this.computerService.list(tenant.id, tx) };
        return ResponseBuilder.json(response).get();
    }

    @Post("/company-settings/computers/:id/forget")
    @Emits([RealtimeEventType.COMPUTERS])
    @Transactional(PropagationMode.CREATE_NEW)
    @ApiResponse(ComputerList)
    async forgetComputer(@Raw() req: HttpRequest, @Params() { id }: IdParam) {
        const { user, tenant } = await this.tenantService.requireMember(req);
        const tx = await this.getCurrentTransaction();
        await this.computerService.forget(tenant.id, user, id, tx);
        const response: ComputerList = { computers: await this.computerService.list(tenant.id, tx) };
        return ResponseBuilder.json(response).get();
    }

    //-- add a provider or change its key, proxy URL or allowed models
    @Put("/company-settings/ai-providers/:type")
    @SignalsConfig("tenant")
    @Emits([RealtimeEventType.KEY_SYNC])
    @Transactional(PropagationMode.CREATE_NEW)
    @ApiResponse(SettingsAi)
    async saveProvider(@Raw() req: HttpRequest, @Params() { type }: AiProviderParams, @Body() body: SaveAiProviderBody) {
        const { user, tenant } = await this.tenantService.requireMember(req);
        const existing = await this.db.use(AiProvider).getOne({ _eq: { tenantId: tenant.id, type } });
        const platform = type === AiProviderType.PLATFORM;

        //-- Platform tokens: no key or URL from the company; agents get keys of their own from the platform
        if (platform && (body.keyMask || body.secret || body.baseUrl)) {
            throw Errors.BAD_USER_INPUT("Platform tokens take no key or proxy URL");
        }

        //-- the key itself never comes here: the browser checked it, masked it and sealed it as a secret card
        const keyMask = trimmed(body.keyMask);
        if (!!keyMask !== !!body.secret) {
            throw Errors.BAD_USER_INPUT("A new key comes as its mask and its sealed card");
        }
        if (keyMask !== undefined) {
            const prefix = AI_KEY_PREFIX[type];
            if (!AI_KEY_MASK_PATTERN.test(keyMask) || (prefix && !keyMask.startsWith(prefix))) {
                throw Errors.BAD_USER_INPUT("That does not look like the mask of an API key");
            }
        }

        const baseUrl = trimmed(body.baseUrl);
        if (baseUrl !== undefined && !/^https?:\/\/[^\s/]+/.test(baseUrl)) {
            throw Errors.BAD_USER_INPUT("The proxy URL must start with http:// or https://");
        }

        const models = body.models && [...new Set(body.models.map((model) => model.trim()).filter(Boolean))];
        if (models && (models.length > MAX_MODELS || models.some((model) => !MODEL_PATTERN.test(model)))) {
            throw Errors.BAD_USER_INPUT("Model ids are letters, digits and . _ : / @ -");
        }
        const catalog = platform ? await this.catalog.models(PlatformModelKind.CHAT) : [];
        if (platform && models?.some((model) => !catalog.includes(model))) {
            throw Errors.BAD_USER_INPUT(`Platform tokens offer only: ${catalog.join(", ")}`);
        }

        //-- the sealed key is widened to the company's agents by key sync
        const update: Partial<AiProvider> = {
            ...(keyMask && body.secret && { keyMask, secret: body.secret, status: AiProviderStatus.VALID }),
            ...(baseUrl && { baseUrl }),
            ...(models && { models }),
        };

        const tx = await this.getCurrentTransaction();

        if (existing) {
            if (Object.keys(update).length) {
                await this.db.use(AiProvider, tx).updateById(existing.id, update);
                //-- the company's LiteLLM team allows the same models
                if (platform && models) {
                    await this.platformTokens.setModels(tenant.id, models);
                }
            }
        } else {
            if (type === AiProviderType.LITELLM ? !baseUrl : !platform && !keyMask) {
                throw Errors.BAD_USER_INPUT(type === AiProviderType.LITELLM ? "The proxy URL is required" : "The API key is required");
            }
            //-- a new provider is used last
            const others = await this.db.use(AiProvider, tx).getRecords({ _eq: { tenantId: tenant.id } }, { projection: ["priority"] });
            const priority = Math.max(-1, ...others.map((other) => other.priority ?? -1)) + 1;
            if (platform) {
                await this.platformTokens.ensureTeam(tenant, models || catalog, tx);
            }
            await this.db.use(AiProvider, tx).createOne({
                tenantId: tenant.id,
                type,
                status: AiProviderStatus.VALID,
                models: platform ? catalog : DEFAULT_MODELS[type],
                priority,
                ...update,
            });
            await this.activityService.log({ tenantId: tenant.id, actor: user.email, actorUserId: user.id, verb: "added AI provider", object: PROVIDER_NAMES[type] }, tx);
        }

        return ResponseBuilder.json(await this.aiOf(tenant.id, tx)).get();
    }

    @Del("/company-settings/ai-providers/:type")
    @SignalsConfig("tenant")
    @Transactional(PropagationMode.CREATE_NEW)
    @ApiResponse(SettingsAi)
    async removeProvider(@Raw() req: HttpRequest, @Params() { type }: AiProviderParams) {
        const { user, tenant } = await this.tenantService.requireMember(req);
        const existing = await this.db.use(AiProvider).getOne({ _eq: { tenantId: tenant.id, type } }, { projection: ["id"] });

        if (!existing) {
            throw Errors.NOT_FOUND();
        }

        const tx = await this.getCurrentTransaction();
        await this.db.use(AiProvider, tx).deleteById(existing.id);
        await this.activityService.log({ tenantId: tenant.id, actor: user.email, actorUserId: user.id, verb: "removed AI provider", object: PROVIDER_NAMES[type] }, tx);
        //-- the agents' platform keys go; the company's team keeps its mana for a later re-add
        if (type === AiProviderType.PLATFORM) {
            await this.platformTokens.revokeCompany(tenant.id);
        }

        return ResponseBuilder.json(await this.aiOf(tenant.id, tx)).get();
    }

    //-- the order of use: every provider of the company, first one first
    @Put("/company-settings/ai-provider-order")
    @SignalsConfig("tenant")
    @Transactional(PropagationMode.CREATE_NEW)
    @ApiResponse(SettingsAi)
    async saveProviderOrder(@Raw() req: HttpRequest, @Body() body: SaveProviderOrderBody) {
        const { tenant } = await this.tenantService.requireMember(req);
        const tx = await this.getCurrentTransaction();
        const providers = await this.db.use(AiProvider, tx).getRecords({ _eq: { tenantId: tenant.id } }, { projection: ["id", "type"] });

        const types = body.types || [];
        if (types.length !== providers.length || new Set(types).size !== types.length || providers.some((provider) => !types.includes(provider.type))) {
            throw Errors.BAD_USER_INPUT("The order lists every provider of the company once");
        }
        for (const provider of providers) {
            await this.db.use(AiProvider, tx).updateById(provider.id, { priority: types.indexOf(provider.type) });
        }

        return ResponseBuilder.json(await this.aiOf(tenant.id, tx)).get();
    }

    @Put("/company-settings/budget")
    @ApiResponse(SettingsAi)
    async saveBudget(@Raw() req: HttpRequest, @Body() body: SaveBudgetBody) {
        const { tenant } = await this.tenantService.requireMember(req);
        const cents = [body.capCents, body.agentBudgetCents];

        if (cents.some((value) => !Number.isInteger(value) || value < 0 || value > MAX_CENTS)) {
            throw Errors.BAD_USER_INPUT("Budgets are whole cents, 0 or more");
        }

        if (!Number.isInteger(body.warnAtPct) || body.warnAtPct < 1 || body.warnAtPct > 100) {
            throw Errors.BAD_USER_INPUT("Warn at is a percent from 1 to 100");
        }

        await this.db.use(Tenant).updateById(tenant.id, { capCents: body.capCents, agentBudgetCents: body.agentBudgetCents, warnAtPct: body.warnAtPct });
        return ResponseBuilder.json(await this.aiOf(tenant.id)).get();
    }

    //-- memory (design/memory-settings-plan.md): polled while the AWS console connects the storage
    @Get("/company-settings/memory")
    @ApiResponse(SettingsMemory)
    async getMemory(@Raw() req: HttpRequest) {
        const { tenant } = await this.tenantService.requireMember(req);
        return ResponseBuilder.json(await this.memoryService.getSettings(tenant)).get();
    }

    //-- the default storage becomes platform storage (AWS storage connects through the quick-create link); refused when
    //-- the access test fails
    @Put("/company-settings/memory")
    @Emits([RealtimeEventType.MEMORY_SETTING])
    @Transactional(PropagationMode.CREATE_NEW)
    @ApiResponse(SettingsMemory)
    async saveMemory(@Raw() req: HttpRequest, @Body() body: SaveMemoryBody) {
        const { user, tenant } = await this.tenantService.requireMember(req);
        const tx = await this.getCurrentTransaction();
        await this.memoryService.save(tenant, { id: user.id, email: user.email || "" }, body, tx);
        return ResponseBuilder.json(await this.memoryOf(tenant.id, tx)).get();
    }

    @Post("/company-settings/memory/test")
    @ApiResponse(MemoryTestResponse)
    async testMemory(@Raw() req: HttpRequest) {
        const { tenant } = await this.tenantService.requireMember(req);
        return ResponseBuilder.json(await this.memoryService.test(tenant)).get();
    }

    //-- the AWS console link that creates the role (and the bucket); the stack reports back through SNS and the storage
    //-- becomes the default
    @Post("/company-settings/memory/aws/connect")
    @ApiResponse(ConnectAwsResponse)
    async connectAws(@Raw() req: HttpRequest) {
        const { tenant } = await this.tenantService.requireMember(req);
        return ResponseBuilder.json(await this.memoryService.connect(tenant)).get();
    }

    @Put("/company-settings/memory/embedding")
    @Emits([RealtimeEventType.MEMORY_SETTING])
    @Transactional(PropagationMode.CREATE_NEW)
    @ApiResponse(SettingsMemory)
    async saveEmbedding(@Raw() req: HttpRequest, @Body() body: SaveEmbeddingBody) {
        const { user, tenant } = await this.tenantService.requireMember(req);
        const tx = await this.getCurrentTransaction();
        await this.memoryService.saveEmbedding(tenant, { id: user.id, email: user.email || "" }, body, tx);
        return ResponseBuilder.json(await this.memoryOf(tenant.id, tx)).get();
    }

    private async memoryOf(tenantId: string, tx?: ITransaction) {
        const tenant = await this.db.use(Tenant, tx).getById(tenantId);
        if (!tenant) {
            throw Errors.NOT_FOUND();
        }
        return await this.memoryService.getSettings(tenant, tx);
    }

    private async aiOf(tenantId: string, tx?: ITransaction) {
        const tenant = await this.db.use(Tenant, tx).getById(tenantId);
        if (!tenant) {
            throw Errors.NOT_FOUND();
        }
        return await this.settingsService.getAi(tenant, tx);
    }
}
