import { IdParam } from "@clairejs/core";
import { AbstractDbAdapter } from "@clairejs/orm";
import { AbstractHttpController, ApiResponse, Body, Controller, Get, type HttpRequest, Params, Post, Raw, ResponseBuilder } from "@clairejs/server";

import { BuyManaBody, ManaInfo, ManaPurchaseInfo } from "common";

import { ManaService } from "../services/mana-service";
import { TenantService } from "../services/tenant-service";

//-- The company's mana and bills (docs/platform-tokens-billing-plan.md §3.2, §4.5)
@Controller()
export class BillingController extends AbstractHttpController {
    constructor(
        protected readonly db: AbstractDbAdapter,
        private readonly tenantService: TenantService,
        private readonly manaService: ManaService,
    ) {
        super(db);
    }

    @Get("/billing/mana")
    @ApiResponse(ManaInfo)
    async getMana(@Raw() req: HttpRequest) {
        const { tenant } = await this.tenantService.requireMember(req);
        return ResponseBuilder.json(await this.manaService.info(tenant)).get();
    }

    //-- a pending purchase with the transfer's QR; mana is added when the payment service reports the transfer
    @Post("/billing/mana/purchases")
    @ApiResponse(ManaPurchaseInfo)
    async buyMana(@Raw() req: HttpRequest, @Body() body: BuyManaBody) {
        const { user, tenant } = await this.tenantService.requireMember(req);
        return ResponseBuilder.json(await this.manaService.buy(tenant, body.usd, user.id)).get();
    }

    @Get("/billing/mana/purchases/:id")
    @ApiResponse(ManaPurchaseInfo)
    async getPurchase(@Raw() req: HttpRequest, @Params() { id }: IdParam) {
        const { tenant } = await this.tenantService.requireMember(req);
        return ResponseBuilder.json(await this.manaService.get(tenant.id, id)).get();
    }
}
