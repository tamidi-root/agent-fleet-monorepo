import { AbstractDbAdapter } from "@clairejs/orm";
import { AbstractHttpController, ApiResponse, Body, Controller, Get, type HttpRequest, Post, Raw, ResponseBuilder } from "@clairejs/server";

import {
    AdminBillingSetup,
    LinkedBankAccounts,
    LinkRedirect,
    ListVatInvoiceTemplatesBody,
    LookupBankAccountsBody,
    ReuseBankAccountBody,
    SaveVatInvoiceConfigBody,
    VatInvoiceTemplates,
} from "common";

import { BillingSetupService } from "../../services/billing-setup-service";
import { AdminRequired } from "../security/admin-auth";

//-- System settings, Billing tab: the platform's receiving bank account and e-invoice provider account.
@Controller({ mount: "/admin/billing" })
export class AdminBillingController extends AbstractHttpController {
    constructor(
        protected readonly db: AbstractDbAdapter,
        private readonly billing: BillingSetupService,
    ) {
        super(db);
    }

    @AdminRequired()
    @Get("/setup")
    @ApiResponse(AdminBillingSetup)
    async getSetup(@Raw() _req: HttpRequest) {
        return ResponseBuilder.json(await this.billing.getSetup()).get();
    }

    @AdminRequired()
    @Post("/payout/prepare-link")
    @ApiResponse(LinkRedirect)
    async prepareLink(@Raw() _req: HttpRequest) {
        return ResponseBuilder.json(await this.billing.prepareLink()).get();
    }

    @AdminRequired()
    @Post("/payout/lookup")
    @ApiResponse(LinkedBankAccounts)
    async lookupLinked(@Raw() _req: HttpRequest, @Body() body: LookupBankAccountsBody) {
        return ResponseBuilder.json(await this.billing.lookupLinked(body.bankAccountNumber)).get();
    }

    @AdminRequired()
    @Post("/payout/reuse")
    @ApiResponse(AdminBillingSetup)
    async reuseLinked(@Raw() _req: HttpRequest, @Body() body: ReuseBankAccountBody) {
        return ResponseBuilder.json(await this.billing.reuseLinked(body.bankAccountId)).get();
    }

    @AdminRequired()
    @Post("/payout/prepare-unlink")
    @ApiResponse(LinkRedirect)
    async prepareUnlink(@Raw() _req: HttpRequest) {
        return ResponseBuilder.json(await this.billing.prepareUnlink()).get();
    }

    @AdminRequired()
    @Post("/einvoice/templates")
    @ApiResponse(VatInvoiceTemplates)
    async listTemplates(@Raw() _req: HttpRequest, @Body() body: ListVatInvoiceTemplatesBody) {
        return ResponseBuilder.json(await this.billing.listTemplates(body)).get();
    }

    @AdminRequired()
    @Post("/einvoice")
    @ApiResponse(AdminBillingSetup)
    async saveEinvoice(@Raw() _req: HttpRequest, @Body() body: SaveVatInvoiceConfigBody) {
        return ResponseBuilder.json(await this.billing.saveEinvoice(body)).get();
    }

    @AdminRequired()
    @Post("/einvoice/refresh-templates")
    @ApiResponse(AdminBillingSetup)
    async refreshTemplates(@Raw() _req: HttpRequest) {
        return ResponseBuilder.json(await this.billing.refreshTemplates()).get();
    }

    @AdminRequired()
    @Post("/einvoice/disable")
    @ApiResponse(AdminBillingSetup)
    async disableEinvoice(@Raw() _req: HttpRequest) {
        return ResponseBuilder.json(await this.billing.disableEinvoice()).get();
    }
}
