import { AbstractDbAdapter, PropagationMode, Transactional } from "@clairejs/orm";
import {
    AbstractHttpController,
    ApiResponse,
    Body,
    Controller,
    Get,
    type HttpRequest,
    Post,
    Put,
    Raw,
    ResponseBuilder,
} from "@clairejs/server";

import {
    Activity,
    ActivityStatus,
    CheckDomainBody,
    CreateTenantBody,
    DomainCheckResult,
    Tenant,
    TenantMember,
    TenantMemberRole,
    TenantOverview,
    UpdateTenantBody,
    User,
    UserCompany,
} from "common";

import { DnsService } from "../services/dns-service";
import { SessionService } from "../services/session-service";
import { TenantService } from "../services/tenant-service";
import { Errors } from "../utils/errors";

@Controller()
export class TenantController extends AbstractHttpController {
    constructor(
        protected readonly db: AbstractDbAdapter,
        private readonly sessionService: SessionService,
        private readonly tenantService: TenantService,
        private readonly dnsService: DnsService,
    ) {
        super(db);
    }

    @Post("/tenant/check-domain")
    @ApiResponse(DomainCheckResult)
    async checkDomain(@Raw() req: HttpRequest, @Body() body: CheckDomainBody) {
        this.sessionService.getUserFromRequest(req);
        const info = await this.dnsService.check(body.domain);
        const response: DomainCheckResult = { ...info, taken: info.valid && (await this.tenantService.isDomainTaken(info.domain)) };
        return ResponseBuilder.json(response).get();
    }

    //-- onboarding: the signed-in user creates a company and becomes its owner
    @Post("/tenant")
    @Transactional(PropagationMode.CREATE_NEW)
    @ApiResponse(UserCompany)
    async createTenant(@Raw() req: HttpRequest, @Body() body: CreateTenantBody) {
        const user = this.sessionService.getUserFromRequest(req);
        const name = body.name.trim();

        if (!name) {
            throw Errors.BAD_USER_INPUT("Company name is required");
        }

        //-- one company per person
        const tx = await this.getCurrentTransaction();
        if (await this.db.use(TenantMember, tx).getOne({ _eq: { userId: user.id, role: TenantMemberRole.OWNER } }, { projection: ["id"] })) {
            throw Errors.COMPANY_EXISTS("You already have a company");
        }

        if (body.acceptTerms !== true) {
            throw Errors.BAD_USER_INPUT("The terms must be accepted");
        }

        //-- the domain can't change later, so it must already receive mail
        const dnsInfo = await this.dnsService.check(body.emailDomain);

        if (!dnsInfo.valid || !dnsInfo.mx.length) {
            throw Errors.DOMAIN_NOT_VERIFIED(`No MX records for ${dnsInfo.domain}`);
        }

        if (await this.tenantService.isDomainTaken(dnsInfo.domain)) {
            throw Errors.DOMAIN_TAKEN();
        }

        const tenant = await this.tenantService.createTenant({ name, emailDomain: dnsInfo.domain, ownerId: user.id }, tx);

        await this.db.use(Activity, tx).createOne({
            tenantId: tenant.id,
            actor: user.email,
            verb: "created company",
            object: tenant.name,
            status: ActivityStatus.DONE,
        });

        const response: UserCompany = {
            id: tenant.id,
            name: tenant.name,
            emailDomain: tenant.emailDomain,
            role: TenantMemberRole.OWNER,
            agentCount: 0,
        };

        return ResponseBuilder.json(response).get();
    }

    @Get("/tenant/current")
    @ApiResponse(TenantOverview)
    async getCurrent(@Raw() req: HttpRequest) {
        const { tenant } = await this.tenantService.requireMember(req);
        return ResponseBuilder.json(await this.overview(tenant)).get();
    }

    @Put("/tenant/current")
    @ApiResponse(TenantOverview)
    async updateCurrent(@Raw() req: HttpRequest, @Body() body: UpdateTenantBody) {
        const { tenant } = await this.tenantService.requireMember(req);
        const name = body.name.trim();

        if (!name) {
            throw Errors.BAD_USER_INPUT("Company name is required");
        }

        await this.db.use(Tenant).updateById(tenant.id, { name });
        return ResponseBuilder.json(await this.overview({ ...tenant, name })).get();
    }

    private async overview(tenant: Tenant) {
        const owner = await this.db.use(User).getById(tenant.ownerId, { projection: ["email"] });
        return await this.tenantService.getOverview(tenant, owner?.email || "");
    }
}
