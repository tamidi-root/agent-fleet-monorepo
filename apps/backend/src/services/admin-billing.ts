import { type AdminBillingPeriod, BILLING_DAYS_PER_MONTH } from "common";

const DAY_MS = 24 * 60 * 60 * 1000;

//-- calendar month in UTC containing `now`
export const monthOf = (now: number) => {
    const date = new Date(now);
    const start = Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), 1);
    const next = Date.UTC(date.getUTCFullYear(), date.getUTCMonth() + 1, 1);
    return { start, next, end: next - DAY_MS, days: Math.round((next - start) / DAY_MS) };
};

//-- billed days in the month for something created at `createdAt`: from its create day to the month's end
const billedDays = (createdAt: number, month: { start: number; next: number; days: number }) => {
    if (createdAt >= month.next) {
        return 0;
    }
    if (createdAt <= month.start) {
        return month.days;
    }
    const createdDay = Math.floor((createdAt - month.start) / DAY_MS);
    return month.days - createdDay;
};

const prorate = (days: number, pricePerMonthCents: number) => Math.round((days * pricePerMonthCents) / BILLING_DAYS_PER_MONTH);

//-- The running month of one tenant, projected to the month's end (design notes §14a): members are its agents
//-- that are not retired, each prorated by day from its create date on a 30-day month; computers the same.
export const projectMonth = (input: {
    now: number;
    tenantCreatedAt: number;
    memberCreatedAt: number[];
    computerCreatedAt: number[];
    pricePerMemberCents: number;
    pricePerComputerCents: number;
    invoiceDay: number;
}): AdminBillingPeriod => {
    const month = monthOf(input.now);
    const memberDays = input.memberCreatedAt.reduce((sum, createdAt) => sum + billedDays(createdAt, month), 0);
    const computerDays = input.computerCreatedAt.reduce((sum, createdAt) => sum + billedDays(createdAt, month), 0);
    const memberCents = prorate(memberDays, input.pricePerMemberCents);
    const computerCents = prorate(computerDays, input.pricePerComputerCents);
    const fromCreateDate = input.tenantCreatedAt > month.start;

    return {
        start: fromCreateDate ? input.tenantCreatedAt : month.start,
        end: month.end,
        fromCreateDate,
        members: input.memberCreatedAt.length,
        memberDays,
        memberCents,
        computers: input.computerCreatedAt.length,
        computerDays,
        computerCents,
        totalCents: memberCents + computerCents,
        //-- the invoice for this month is issued on the invoice day of the next one
        issuesAt: month.next + (input.invoiceDay - 1) * DAY_MS,
        inProgress: true,
    };
};
