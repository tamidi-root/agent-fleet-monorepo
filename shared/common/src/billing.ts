//-- Pricing (design notes §14a). Amounts in US cents to avoid float math.
export const PRICE_PER_MEMBER_MONTH_CENTS = 100;
export const PRICE_PER_COMPUTER_MONTH_CENTS = 50;
//-- By day on a 30-day month. Members: each day they were active (a day with any active time counts in full;
//-- deactivated days are not billed). Computers: from registration to removal.
export const BILLING_DAYS_PER_MONTH = 30;
