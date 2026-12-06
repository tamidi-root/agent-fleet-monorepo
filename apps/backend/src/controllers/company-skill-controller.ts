import { AbstractDbAdapter, PropagationMode, Transactional } from "@clairejs/orm";
import { AbstractHttpController, ApiResponse, Body, Controller, Del, Get, type HttpRequest, Params, Post, Put, Raw, ResponseBuilder } from "@clairejs/server";
import { Data, Field } from "@clairejs/core";

import { CompanySkillListResponse, SaveCompanySkillBody } from "common";

import { CompanySkillService } from "../services/company-skill-service";
import { TenantService } from "../services/tenant-service";
import { Errors } from "../utils/errors";
import { SignalsConfig } from "../helpers/realtime-emits";

@Data({ relaxed: true })
class SkillIdParam {
    @Field({ isRequired: true })
    skillId!: string;
}

//-- Knowledge & Skills → Skills: the company's own skills, written by the owner. Their instructions are sealed in the
//-- browser; agents get them through key sync.
@Controller()
export class CompanySkillController extends AbstractHttpController {
    constructor(
        protected readonly db: AbstractDbAdapter,
        private readonly tenantService: TenantService,
        private readonly skills: CompanySkillService,
    ) {
        super(db);
    }

    //-- the owner writes the company's skills (they change how its agents work)
    private async owner(req: HttpRequest) {
        const member = await this.tenantService.requireMember(req);
        if (member.tenant.ownerId !== member.user.id) throw Errors.ACCESS_DENIED("Only the company owner changes its skills");
        return member;
    }

    @Get("/company-skills")
    @ApiResponse(CompanySkillListResponse)
    async list(@Raw() req: HttpRequest) {
        const { tenant } = await this.tenantService.requireMember(req);
        return ResponseBuilder.json(await this.skills.list(tenant.id)).get();
    }

    @Post("/company-skills")
    @SignalsConfig("tenant")
    @Transactional(PropagationMode.CREATE_NEW)
    @ApiResponse(CompanySkillListResponse)
    async create(@Raw() req: HttpRequest, @Body() body: SaveCompanySkillBody) {
        const { user, tenant } = await this.owner(req);
        const tx = await this.getCurrentTransaction();
        await this.skills.create(tenant.id, user.id, body, tx);
        return ResponseBuilder.json(await this.skills.list(tenant.id, tx)).get();
    }

    @Put("/company-skills/:skillId")
    @SignalsConfig("tenant")
    @Transactional(PropagationMode.CREATE_NEW)
    @ApiResponse(CompanySkillListResponse)
    async update(@Raw() req: HttpRequest, @Params() { skillId }: SkillIdParam, @Body() body: SaveCompanySkillBody) {
        const { user, tenant } = await this.owner(req);
        const tx = await this.getCurrentTransaction();
        await this.skills.update(tenant.id, user.id, skillId, body, tx);
        return ResponseBuilder.json(await this.skills.list(tenant.id, tx)).get();
    }

    @Del("/company-skills/:skillId")
    @SignalsConfig("tenant")
    @Transactional(PropagationMode.CREATE_NEW)
    @ApiResponse(CompanySkillListResponse)
    async retire(@Raw() req: HttpRequest, @Params() { skillId }: SkillIdParam) {
        const { tenant } = await this.owner(req);
        const tx = await this.getCurrentTransaction();
        await this.skills.retire(tenant.id, skillId, tx);
        return ResponseBuilder.json(await this.skills.list(tenant.id, tx)).get();
    }
}
