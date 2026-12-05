import { IdParam } from "@clairejs/core";
import { AbstractDbAdapter } from "@clairejs/orm";
import { AbstractHttpController, ApiResponse, Body, Controller, Del, Get, type HttpRequest, Params, Post, Put, Raw, ResponseBuilder } from "@clairejs/server";

import { AddPlatformModelBody, PlatformTokensSettings, SavePlatformMarkupBody } from "common";

import { BillService } from "../../services/bill-service";
import { PlatformCatalogService } from "../../services/platform-catalog-service";
import { SessionService } from "../../services/session-service";
import { AdminRequired } from "../security/admin-auth";

//-- Platform admin, Settings → Platform tokens (docs/platform-tokens-billing-plan.md §4.3): the markup, written to the
//-- platform LiteLLM's cost margin, and the catalog. Also: a bill marked paid by hand.
@Controller({ mount: "/admin" })
export class AdminPlatformTokensController extends AbstractHttpController {
    constructor(
        protected readonly db: AbstractDbAdapter,
        private readonly catalog: PlatformCatalogService,
        private readonly bills: BillService,
        private readonly sessionService: SessionService,
    ) {
        super(db);
    }

    @AdminRequired()
    @Get("/platform-tokens")
    @ApiResponse(PlatformTokensSettings)
    async get(@Raw() _req: HttpRequest) {
        return ResponseBuilder.json(await this.catalog.get()).get();
    }

    @AdminRequired()
    @Put("/platform-tokens")
    @ApiResponse(PlatformTokensSettings)
    async saveMarkup(@Raw() req: HttpRequest, @Body() body: SavePlatformMarkupBody) {
        const { email } = this.sessionService.getAdminFromRequest(req);
        return ResponseBuilder.json(await this.catalog.saveMarkup(body, email || "admin")).get();
    }

    @AdminRequired()
    @Post("/platform-models")
    @ApiResponse(PlatformTokensSettings)
    async addModel(@Raw() _req: HttpRequest, @Body() body: AddPlatformModelBody) {
        return ResponseBuilder.json(await this.catalog.addModel(body.model, body.kind)).get();
    }

    @AdminRequired()
    @Del("/platform-models/:id")
    @ApiResponse(PlatformTokensSettings)
    async removeModel(@Raw() _req: HttpRequest, @Params() { id }: IdParam) {
        return ResponseBuilder.json(await this.catalog.removeModel(decodeURIComponent(id))).get();
    }

    //-- a transfer the payment service didn't match to the bill (wrong memo or amount)
    @AdminRequired()
    @Post("/bills/:id/mark-paid")
    async markBillPaid(@Raw() _req: HttpRequest, @Params() { id }: IdParam) {
        await this.bills.markPaid(id);
        return ResponseBuilder.json({ success: true }).get();
    }
}
