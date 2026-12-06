import { AbstractModel, Column, Model } from "@clairejs/core";

//-- Platform-wide settings: one record. ADMIN_EMAIL is seeded by the first migration and is the only
//-- account allowed into the platform admin app.
@Model()
export class SystemSetting extends AbstractModel {
    @Column({ description: "Email of the platform admin (Google account)", textLength: 256 })
    ADMIN_EMAIL?: string;

    //-- pricing (design notes §14a), US cents
    @Column({ description: "Price per team member per month, in cents" })
    PRICE_PER_MEMBER_CENTS?: number;

    @Column({ description: "Price per computer per month, in cents" })
    PRICE_PER_COMPUTER_CENTS?: number;

    //-- prices are in USD; quotes are also shown in this currency, at QUOTE_RATIO units per 1 USD
    @Column({ description: "Currency prices are also quoted in, e.g. VND" })
    QUOTE_CURRENCY?: string;

    @Column({ description: "Units of the quote currency per 1 USD" })
    QUOTE_RATIO?: number;

    //-- billing: tenants pay into the linked bank account (PayoutAccount); a VAT e-invoice is issued through
    //-- the VatInvoiceConfig provider account
    @Column({ description: "The linked receiving bank account (PayoutAccount id)", textLength: 64 })
    PAYOUT_ACCOUNT_ID?: string;

    @Column({ description: "Billing contact email" })
    BILLING_EMAIL?: string;

    @Column({ description: "Day of month invoices are issued" })
    INVOICE_DAY?: number;

    @Column({ description: "VAT on invoices, in percent", floating: true })
    VAT_RATE?: number;

    //-- on VAT e-invoices: the buyer when the tenant owner set no invoice info, and the line item names
    @Column({ description: "Buyer name on invoices of tenants without invoice info", textLength: 256 })
    INVOICE_BUYER_NAME?: string;

    @Column({ description: "Line item for a monthly bill, followed by MM/YYYY", textLength: 256 })
    INVOICE_BILL_LINE?: string;

    @Column({ description: "Line item for an AI credit pack, followed by its price", textLength: 256 })
    INVOICE_MANA_LINE?: string;

    //-- Platform tokens: the margin on model calls, written to the platform LiteLLM's cost margin
    @Column({ description: "Markup on every provider without its own, in percent", floating: true })
    MANA_MARKUP_PCT?: number;

    @Column({ description: "Markup on Anthropic models, in percent; unset: the default", floating: true })
    MANA_MARKUP_ANTHROPIC_PCT?: number;

    @Column({ description: "Markup on OpenAI models, in percent; unset: the default", floating: true })
    MANA_MARKUP_OPENAI_PCT?: number;

    @Column({ description: "Markup on Gemini models, in percent; unset: the default", floating: true })
    MANA_MARKUP_GEMINI_PCT?: number;

    //-- default rate limits, for tenants without an override
    @Column({ description: "Requests per minute per agent" })
    RATE_REQUESTS_PER_MIN_PER_AGENT?: number;

    @Column({ description: "Tokens per minute per tenant" })
    RATE_TOKENS_PER_MIN_PER_TENANT?: number;

    @Column({ description: "Concurrent tasks per agent" })
    RATE_CONCURRENT_TASKS_PER_AGENT?: number;

    @Column({ description: "Relay messages per minute per tenant" })
    RATE_RELAY_MESSAGES_PER_MIN_PER_TENANT?: number;

    //-- tenant limits every tenant starts with
    @Column({ description: "Max agents per tenant" })
    MAX_AGENTS_PER_TENANT?: number;

    @Column({ description: "Max computers per tenant" })
    MAX_COMPUTERS_PER_TENANT?: number;

    //-- knowledge files (docs/shared-memory-plan.md): checked in the console, at upload, and by the agent before processing
    @Column({ description: "Max size of a knowledge PDF, in bytes" })
    KNOWLEDGE_PDF_MAX_BYTES?: number;

    @Column({ description: "Max size of a knowledge image, in bytes" })
    KNOWLEDGE_IMAGE_MAX_BYTES?: number;

    @Column({ description: "Max size of a knowledge text file or Word document, in bytes" })
    KNOWLEDGE_TEXT_MAX_BYTES?: number;

    @Column({ description: "Max size of a knowledge spreadsheet, in bytes" })
    KNOWLEDGE_XLSX_MAX_BYTES?: number;

    @Column({ description: "Max rows of a knowledge spreadsheet, every sheet together" })
    KNOWLEDGE_XLSX_MAX_ROWS?: number;

    @Column({ description: "Max columns of a knowledge spreadsheet, its widest sheet" })
    KNOWLEDGE_XLSX_MAX_COLUMNS?: number;
}
