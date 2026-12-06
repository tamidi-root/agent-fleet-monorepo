import { AbstractDbAdapter } from "@clairejs/orm";
import { AbstractHttpController, ApiResponse, Controller, Get, type HttpRequest, Params, Post, Queries, Raw, ResponseBuilder } from "@clairejs/server";

import { AdminPaymentList, AdminPaymentParam, AdminPaymentQuery, SuccessResponse } from "common";

import { AdminPaymentService } from "../../services/admin-payment-service";
import { SessionService } from "../../services/session-service";
import { AdminRequired } from "../security/admin-auth";

//-- Platform admin, Payments page: every mana pack and bill payment, and accepting a transfer by hand.
@Controller({ mount: "/admin" })
export class AdminPaymentsController extends AbstractHttpController {
    constructor(
        protected readonly db: AbstractDbAdapter,
        private readonly payments: AdminPaymentService,
        private readonly sessions: SessionService,
    ) {
        super(db);
    }

    //-- newest first; ?status= for one status
    @AdminRequired()
    @Get("/payments")
    @ApiResponse(AdminPaymentList)
    async list(@Raw() _req: HttpRequest, @Queries() query: AdminPaymentQuery) {
        return ResponseBuilder.json(await this.payments.list(query.page || 1, query.status)).get();
    }

    //-- the admin checked the bank: the money arrived though the payment service didn't match it
    @AdminRequired()
    @Post("/payments/:type/:id/accept")
    @ApiResponse(SuccessResponse)
    async accept(@Raw() req: HttpRequest, @Params() { type, id }: AdminPaymentParam) {
        await this.payments.accept(type, id, this.sessions.getAdminFromRequest(req).email!);
        return ResponseBuilder.json({ success: true }).get();
    }
}
