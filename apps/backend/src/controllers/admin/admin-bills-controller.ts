import { IdParam } from "@clairejs/core";
import { AbstractDbAdapter } from "@clairejs/orm";
import { AbstractHttpController, ApiResponse, Controller, Get, type HttpRequest, Params, Post, Raw, ResponseBuilder } from "@clairejs/server";

import { AdminBillDetail, AdminBillList } from "common";

import { AdminBillService } from "../../services/admin-bill-service";
import { BillService } from "../../services/bill-service";
import { SessionService } from "../../services/session-service";
import { AdminRequired } from "../security/admin-auth";

//-- Platform admin, Billing page: issued bills across companies, a bill's breakdown and payment log.
@Controller({ mount: "/admin" })
export class AdminBillsController extends AbstractHttpController {
    constructor(
        protected readonly db: AbstractDbAdapter,
        private readonly adminBills: AdminBillService,
        private readonly bills: BillService,
        private readonly sessions: SessionService,
    ) {
        super(db);
    }

    //-- newest period first; ?tenantId= for one company
    @AdminRequired()
    @Get("/bills")
    @ApiResponse(AdminBillList)
    async list(@Raw() req: HttpRequest) {
        const query = req.getQuery<{ page?: string; tenantId?: string }>();
        return ResponseBuilder.json(await this.adminBills.list(Number(query?.page) || 1, query?.tenantId || undefined)).get();
    }

    @AdminRequired()
    @Get("/bills/:id")
    @ApiResponse(AdminBillDetail)
    async detail(@Raw() _req: HttpRequest, @Params() { id }: IdParam) {
        return ResponseBuilder.json(await this.adminBills.detail(id)).get();
    }

    //-- a transfer the payment service didn't match (wrong memo or amount): settled like a paid webhook
    @AdminRequired()
    @Post("/bills/:id/mark-paid")
    @ApiResponse(AdminBillDetail)
    async markPaid(@Raw() req: HttpRequest, @Params() { id }: IdParam) {
        await this.bills.markPaid(undefined, id, this.sessions.getAdminFromRequest(req).email!);
        return ResponseBuilder.json(await this.adminBills.detail(id)).get();
    }
}
