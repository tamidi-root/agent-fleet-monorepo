import { type AdminBillingPeriod, BILLING_DAYS_PER_MONTH } from "common";

const DAY_MS = 24 * 60 * 60 * 1000;

//-- calendar month in UTC containing `now`
export const monthOf = (now: number) => {
    const date = new Date(now);
    const start = Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), 1);
    const next = Date.UTC(date.getUTCFullYear(), date.getUTCMonth() + 1, 1);
    return { start, next, end: next - DAY_MS, days: Math.round((next - start) / DAY_MS) };
};

//-- a billed period: from `start`, until `end` if it ended
export interface BilledPeriod {
    start: number;
    end?: number;
}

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
//-- members for each day they were active (deactivated days are not billed). Computers are not billed.
export const projectMonth = (input: {
    now: number;
    tenantCreatedAt: number;
    //-- per member: its active periods
    memberPeriods: BilledPeriod[][];
    pricePerMemberCents: number;
    invoiceDay: number;
}): AdminBillingPeriod => {
    const month = monthOf(input.now);
    const daysPerMember = input.memberPeriods.map((periods) => activeDays(periods, month));
    const memberDays = daysPerMember.reduce((sum, days) => sum + days, 0);
    const memberCents = prorate(memberDays, input.pricePerMemberCents);
    const fromCreateDate = input.tenantCreatedAt > month.start;

    return {
        start: fromCreateDate ? input.tenantCreatedAt : month.start,
        end: month.end,
        fromCreateDate,
        members: daysPerMember.filter((days) => days > 0).length,
        memberDays,
        memberCents,
        totalCents: memberCents,
        //-- the invoice for this month is issued on the invoice day of the next one
        issuesAt: month.next + (input.invoiceDay - 1) * DAY_MS,
        inProgress: true,
    };
};
