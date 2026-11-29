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

//-- a billed period: from `start`, until `end` if it ended (a removed computer)
export interface BilledPeriod {
    start: number;
    end?: number;
}

//-- billed days in the month for a period: its start day through the day before it ended (or the month's end)
export const periodDays = (period: BilledPeriod, month: { start: number; next: number; days: number }) => {
    const fromStart = billedDays(period.start, month);
    if (period.end === undefined || period.end >= month.next) {
        return fromStart;
    }
    if (period.end <= period.start) {
        return 0;
    }
    //-- days from the end day to the month's end are not billed
    return Math.max(0, fromStart - billedDays(period.end, month));
};

const prorate = (days: number, pricePerMonthCents: number) => Math.round((days * pricePerMonthCents) / BILLING_DAYS_PER_MONTH);

//-- Billed days of one member in the month: the days (UTC) with any active time, counted once even when it was
//-- deactivated and reactivated that day. An open period runs to the month's end (the running month is projected).
export const activeDays = (periods: BilledPeriod[], month: { start: number; next: number }) => {
    const days = new Set<number>();
    for (const period of periods) {
        const start = Math.max(period.start, month.start);
        const end = Math.min(period.end ?? month.next, month.next);
        if (end <= start) continue;
        const first = Math.floor((start - month.start) / DAY_MS);
        const last = Math.floor((end - 1 - month.start) / DAY_MS);
        for (let day = first; day <= last; day++) days.add(day);
    }
    return days.size;
};

//-- The running month of one tenant, projected to the month's end (design notes §14a), by day on a 30-day month:
//-- members for each day they were active (deactivated days are not billed); computers from registration until
//-- removal (an invitation that was never used is not billed).
export const projectMonth = (input: {
    now: number;
    tenantCreatedAt: number;
    //-- per member: its active periods
    memberPeriods: BilledPeriod[][];
    computerPeriods: BilledPeriod[];
    pricePerMemberCents: number;
    pricePerComputerCents: number;
    invoiceDay: number;
}): AdminBillingPeriod => {
    const month = monthOf(input.now);
    const daysPerMember = input.memberPeriods.map((periods) => activeDays(periods, month));
    const memberDays = daysPerMember.reduce((sum, days) => sum + days, 0);
    const computerDays = input.computerPeriods.reduce((sum, period) => sum + periodDays(period, month), 0);
    const memberCents = prorate(memberDays, input.pricePerMemberCents);
    const computerCents = prorate(computerDays, input.pricePerComputerCents);
    const fromCreateDate = input.tenantCreatedAt > month.start;

    return {
        start: fromCreateDate ? input.tenantCreatedAt : month.start,
        end: month.end,
        fromCreateDate,
        members: daysPerMember.filter((days) => days > 0).length,
        memberDays,
        memberCents,
        computers: input.computerPeriods.filter((period) => periodDays(period, month) > 0).length,
        computerDays,
        computerCents,
        totalCents: memberCents + computerCents,
        //-- the invoice for this month is issued on the invoice day of the next one
        issuesAt: month.next + (input.invoiceDay - 1) * DAY_MS,
        inProgress: true,
    };
};
