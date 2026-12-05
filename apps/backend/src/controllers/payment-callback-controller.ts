import { AbstractLogger, IdParam } from "@clairejs/core";
import { AbstractDbAdapter } from "@clairejs/orm";
import { AbstractHttpController, Body, Controller, Get, type HttpRequest, Params, Post, PublicAccess, Raw, ResponseBuilder } from "@clairejs/server";
import { EVENT_ID_HEADER, PAYMENT_PAID_EVENT, parseWebhookEvent, PayoutAccountLinkStatus, SIGNATURE_HEADER, verifySignatureHeader } from "tamidi-payment-sdk/backend";

import { ProcessedEvent } from "common";

import { config } from "../config/config";
import { BillingSetupService } from "../services/billing-setup-service";
import { BillService } from "../services/bill-service";
import { ManaService } from "../services/mana-service";

//-- The Tamidi payment service calling back: the browser returning from SePay's link page, and signed webhooks.
@Controller()
export class PaymentCallbackController extends AbstractHttpController {
    constructor(
        protected readonly db: AbstractDbAdapter,
        private readonly logger: AbstractLogger,
        private readonly billing: BillingSetupService,
        private readonly mana: ManaService,
        private readonly bills: BillService,
    ) {
        super(db);
    }

    //-- SePay's page is done (link or unlink); finish it with the payment service, then back to the admin
    @PublicAccess()
    @Get("/billing/payout/:id/callback")
    async payoutCallback(@Raw() _req: HttpRequest, @Params() { id }: IdParam) {
        let location: string;
        try {
            const status = await this.billing.completeCallback(id);
            location = this.billing.adminReturnUrl(status === PayoutAccountLinkStatus.LINKING ? "failed" : status);
        } catch (err: unknown) {
            const message = err instanceof Error ? err.message : "The bank account link was not completed";
            this.logger.warn("Payout account callback failed", { payoutAccountId: id, message });
            location = this.billing.adminReturnUrl("failed", message);
        }
        return ResponseBuilder.html("").status(302).header("Location", location).get();
    }

    //-- Registered with the payment service as <API_PUBLIC_URL>/callback/payment. The signature covers the JSON the
    //-- payment service sent; the body arrives parsed with no DTO applied, so JSON.stringify gives the same bytes.
    @PublicAccess()
    @Post("/callback/payment")
    async paymentWebhook(@Raw() req: HttpRequest, @Body() body: Record<string, unknown>) {
        const header = (name: string) => {
            const value = (req.headers as Record<string, unknown>)[name];
            return typeof value === "string" && value ? value : undefined;
        };
        const secret = config.PAYMENT_SERVICE_WEBHOOK_SECRET;
        const signature = header(SIGNATURE_HEADER);
        const eventId = header(EVENT_ID_HEADER);

        if (!secret || !signature || !verifySignatureHeader(signature, secret, JSON.stringify(body))) {
            this.logger.warn("Payment webhook rejected: bad signature", { eventId, secretConfigured: !!secret, signed: !!signature });
            return ResponseBuilder.json({ success: false }).status(401).get();
        }
        if (!eventId) {
            return ResponseBuilder.json({ success: false }).status(400).get();
        }

        const event = parseWebhookEvent(body);
        try {
            await this.db.use(ProcessedEvent).createOne({ eventId, eventType: event.type, processedAt: Date.now() });
        } catch (err: unknown) {
            //-- only a lost race on the unique index means "already applied"; anything else must be retried
            if ((err as { name?: unknown })?.name !== "QUERY_UNIQUE_CONSTRAINT") {
                throw err;
            }
            return ResponseBuilder.json({ success: true, duplicate: true }).get();
        }

        if (event.type.startsWith("bank_account.")) {
            await this.billing.applyBankAccountEvent(event.type, event.data);
        } else if (event.type === PAYMENT_PAID_EVENT) {
            const paymentRef = typeof event.data.paymentRef === "string" ? event.data.paymentRef : "";
            const paidAt = typeof event.data.paidAt === "number" ? event.data.paidAt : undefined;
            const text = (value: unknown) => (typeof value === "string" && value ? value : undefined);
            const paid = {
                paidAt,
                amount: typeof event.data.amount === "number" ? event.data.amount : undefined,
                gateway: text(event.data.gateway),
                externalTransactionId: text(event.data.externalTransactionId) ?? (typeof event.data.externalTransactionId === "number" ? String(event.data.externalTransactionId) : undefined),
            };
            //-- a mana purchase or a monthly bill; an unknown reference is acknowledged so the delivery queue moves on
            if (!paymentRef || !((await this.mana.applyPaid(paymentRef, paidAt)) || (await this.bills.applyPaid(paymentRef, paid)))) {
                this.logger.info("Payment webhook: payment.paid with nothing to settle", { eventId, paymentRef });
            }
        } else {
            //-- a new event type must not wedge the payment service's delivery queue in retries
            this.logger.warn("Payment webhook: unknown event type", { eventId, type: event.type });
        }
        return ResponseBuilder.json({ success: true }).get();
    }
}
