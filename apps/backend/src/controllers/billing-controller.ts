import { IdParam } from "@clairejs/core";
import { AbstractDbAdapter } from "@clairejs/orm";
import { AbstractHttpController, ApiResponse, Body, Controller, Get, type HttpRequest, Params, Post, Queries, Raw, ResponseBuilder } from "@clairejs/server";

import { BillDetail, BillPage, BillPageQuery, BillPayment, BuyManaBody, InvoiceInfo, invoiceInfoProblem, ManaInfo, ManaPurchaseInfo, Tenant } from "common";

import { BillService } from "../services/bill-service";
import { ManaService } from "../services/mana-service";
import { clearable } from "../services/project-service";
import { TenantService } from "../services/tenant-service";
import { Errors } from "../utils/errors";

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
    async getBills(@Raw() req: HttpRequest, @Queries() query: BillPageQuery) {
        const { tenant } = await this.tenantService.requireMember(req);
        return ResponseBuilder.json(await this.bills.list(tenant, query.page || 1)).get();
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

    //-- the buyer on the company's VAT invoices: any member reads it, the tenant owner sets it (also while a bill is
    //-- overdue, so the invoice for paying it carries the right buyer)
    @Get("/billing/invoice-info")
    @ApiResponse(InvoiceInfo)
    async getInvoiceInfo(@Raw() req: HttpRequest) {
        const { tenant } = await this.tenantService.requireMember(req);
        return ResponseBuilder.json(this.invoiceInfo(tenant)).get();
    }

    @Post("/billing/invoice-info")
    @ApiResponse(InvoiceInfo)
    async saveInvoiceInfo(@Raw() req: HttpRequest, @Body() body: InvoiceInfo) {
        const { user, tenant } = await this.tenantService.requireMember(req);
        if (user.id !== tenant.ownerId) throw Errors.ACCESS_DENIED("The company owner sets the invoice info");
        const info: InvoiceInfo = {
            name: body.name?.trim() || undefined,
            address: body.address?.trim() || undefined,
            taxCode: body.taxCode?.replace(/\s+/g, "") || undefined,
        };
        const problem = invoiceInfoProblem(info);
        if (problem) throw Errors.BAD_USER_INPUT(`Invoice info: ${problem}`);
        //-- empty fields are cleared (null unsets them)
        await this.db.use(Tenant).updateById(tenant.id, clearable<Tenant>({ invoiceName: info.name ?? null, invoiceAddress: info.address ?? null, invoiceTaxCode: info.taxCode ?? null }));
        return ResponseBuilder.json(info).get();
    }

    private invoiceInfo(tenant: Tenant): InvoiceInfo {
        return { name: tenant.invoiceName, address: tenant.invoiceAddress, taxCode: tenant.invoiceTaxCode };
    }
}
