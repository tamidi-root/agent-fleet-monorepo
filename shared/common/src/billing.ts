//-- Pricing (design notes §14a). Amounts in US cents to avoid float math.
export const PRICE_PER_MEMBER_MONTH_CENTS = 100;
export const PRICE_PER_COMPUTER_MONTH_CENTS = 50;
//-- By day on a 30-day month. Members: each day they were active (a day with any active time counts in full;
//-- deactivated days are not billed). Computers: from registration to removal.
export const BILLING_DAYS_PER_MONTH = 30;

//-- Platform tokens (docs/platform-tokens-billing-plan.md): 1,000 mana = $1 of model usage at the platform price
export const MANA_PER_USD = 1000;
//-- the packs a company can buy, in US dollars
export const MANA_PACKS_USD = [1, 5, 10, 20];
//-- the platform catalog at launch: what a company's Platform tokens allow until the owner narrows it
export const PLATFORM_LAUNCH_MODELS = ["claude-opus-5-5", "claude-sonnet-5-5", "claude-haiku-5-5"];

//-- prices are quoted in VND at QUOTE_RATIO, VAT added on top at VAT_RATE (admin console defaults)
export const DEFAULT_QUOTE_RATIO = 26000;
export const DEFAULT_VAT_RATE = 8;

//-- VAT e-invoice line items (admin console, Billing): the name, then the bill's month or the pack's price
export const DEFAULT_INVOICE_BILL_LINE = "Phí sử dụng dịch vụ";
export const DEFAULT_INVOICE_MANA_LINE = "Gói AI token";
//-- "Phí sử dụng dịch vụ 11/2026": periods start on the 1st, UTC
export const invoiceBillLine = (name: string, periodStart: number) => {
    const date = new Date(periodStart);
    return `${name} ${String(date.getUTCMonth() + 1).padStart(2, "0")}/${date.getUTCFullYear()}`;
};
//-- "Gói AI token $10"
export const invoiceManaLine = (name: string, usd: number) => `${name} $${usd}`;

//-- a pack's price in the quote currency: rounded up to 1,000, then VAT on top (VAT buys no mana)
export const manaQuote = (usd: number, quoteRatio: number, vatRate: number) => {
    const amount = Math.ceil((usd * quoteRatio) / 1000) * 1000;
    const vat = Math.round((amount * vatRate) / 100);
    return { amount, vat, total: amount + vat };
};
