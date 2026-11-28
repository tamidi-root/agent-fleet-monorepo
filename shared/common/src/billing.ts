//-- Pricing (design notes §14a). Amounts in US cents to avoid float math.
export const PRICE_PER_MEMBER_MONTH_CENTS = 100;
export const PRICE_PER_COMPUTER_MONTH_CENTS = 50;
//-- Prorated by day from each member's or computer's create date, on a 30-day month.
export const BILLING_DAYS_PER_MONTH = 30;
