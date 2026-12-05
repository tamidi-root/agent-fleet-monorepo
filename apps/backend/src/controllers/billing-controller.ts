import { IdParam } from "@clairejs/core";
import { AbstractDbAdapter } from "@clairejs/orm";
import { AbstractHttpController, ApiResponse, Body, Controller, Get, type HttpRequest, Params, Post, Raw, ResponseBuilder } from "@clairejs/server";

import { BillDetail, BillPage, BillPayment, BuyManaBody, ManaInfo, ManaPurchaseInfo } from "common";

import { BillService } from "../services/bill-service";
import { ManaService } from "../services/mana-service";
import { TenantService } from "../services/tenant-service";

//-- The company's mana and bills (docs/platform-tokens-billing-plan.md §3.2, §4.5)
@Controller()
export class BillingController extends AbstractHttpController {
    constructor(
        protected readonly db: AbstractDbAdapter,
        private readonly tenantService: TenantService,
        private readonly manaService: ManaService,
        private readonly bills: BillService,
    ) {
        super(db);
    }

    @Get("/billing/mana")
    @ApiResponse(ManaInfo)
    async getMana(@Raw() req: HttpRequest) {
        const { tenant } = await this.tenantService.requireMember(req);
        return ResponseBuilder.json(await this.manaService.info(tenant)).get();
    }

    //-- the balance read now from the company's spend, and saved
    @Post("/billing/mana/refresh")
    @ApiResponse(ManaInfo)
    async refreshMana(@Raw() req: HttpRequest) {
        const { tenant } = await this.tenantService.requireMember(req);
        return ResponseBuilder.json(await this.manaService.refresh(tenant)).get();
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

    //-- the running month first (page 1), then issued bills, newest first
    @Get("/billing/bills")
    @ApiResponse(BillPage)
    async getBills(@Raw() req: HttpRequest) {
        const { tenant } = await this.tenantService.requireMember(req);
        const page = Number(req.getQuery<{ page?: string }>()?.page) || 1;
        return ResponseBuilder.json(await this.bills.list(tenant, page)).get();
    }

    //-- "current": the running month, projected
    @Get("/billing/bills/:id")
    @ApiResponse(BillDetail)
    async getBill(@Raw() req: HttpRequest, @Params() { id }: IdParam) {
        const { tenant } = await this.tenantService.requireMember(req);
        return ResponseBuilder.json(await this.bills.detail(tenant, id)).get();
    }

    //-- the transfer for a due bill (made once; the same QR each time)
    @Post("/billing/bills/:id/pay")
    @ApiResponse(BillPayment)
    async payBill(@Raw() req: HttpRequest, @Params() { id }: IdParam) {
        const { tenant } = await this.tenantService.requireMember(req);
        return ResponseBuilder.json(await this.bills.pay(tenant, id)).get();
    }

    @Get("/billing/bills/:id/payment")
    @ApiResponse(BillPayment)
    async getBillPayment(@Raw() req: HttpRequest, @Params() { id }: IdParam) {
        const { tenant } = await this.tenantService.requireMember(req);
        return ResponseBuilder.json(await this.bills.payment(tenant, id)).get();
    }

    //-- the console's banner: {} unless a bill is overdue
    @Get("/billing/restriction")
    async getRestriction(@Raw() req: HttpRequest) {
        const { tenant } = await this.tenantService.requireMember(req);
        return ResponseBuilder.json((await this.bills.restriction(tenant)) ?? {}).get();
    }
}
