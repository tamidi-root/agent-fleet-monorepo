import { Register } from "@clairejs/core";
import { AbstractDbAdapter } from "@clairejs/orm";
import { AbstractService } from "@clairejs/server";

import {
    ADMIN_PAYMENTS_PER_PAGE,
    type AdminPaymentList,
    type AdminPaymentRow,
    AdminPaymentStatus,
    AdminPaymentType,
    BillPaymentAttempt,
    BillPaymentAttemptStatus,
    ManaPurchase,
    ManaPurchaseStatus,
    Tenant,
    TenantBill,
    User,
} from "common";

import { Errors } from "../utils/errors";
import { BillService } from "./bill-service";
import { ManaService } from "./mana-service";

const MANA_STATUS: Partial<Record<AdminPaymentStatus, ManaPurchaseStatus>> = {
    [AdminPaymentStatus.PENDING]: ManaPurchaseStatus.PENDING,
    [AdminPaymentStatus.PAID]: ManaPurchaseStatus.PAID,
    [AdminPaymentStatus.EXPIRED]: ManaPurchaseStatus.EXPIRED,
};
const BILL_STATUS: Partial<Record<AdminPaymentStatus, BillPaymentAttemptStatus>> = {
    [AdminPaymentStatus.PENDING]: BillPaymentAttemptStatus.PENDING,
    [AdminPaymentStatus.PAID]: BillPaymentAttemptStatus.PAID,
    [AdminPaymentStatus.FAILED]: BillPaymentAttemptStatus.FAILED,
};
const FROM_MANA: Record<ManaPurchaseStatus, AdminPaymentStatus> = {
    [ManaPurchaseStatus.PENDING]: AdminPaymentStatus.PENDING,
    [ManaPurchaseStatus.PAID]: AdminPaymentStatus.PAID,
    [ManaPurchaseStatus.EXPIRED]: AdminPaymentStatus.EXPIRED,
};
const FROM_BILL: Record<BillPaymentAttemptStatus, AdminPaymentStatus> = {
    [BillPaymentAttemptStatus.PENDING]: AdminPaymentStatus.PENDING,
    [BillPaymentAttemptStatus.PAID]: AdminPaymentStatus.PAID,
    [BillPaymentAttemptStatus.FAILED]: AdminPaymentStatus.FAILED,
};

//-- The admin's Payments page: mana packs and bill payment tries in one list, newest first, and accepting one the
//-- payment service didn't match.
@Register()
export class AdminPaymentService extends AbstractService {
    constructor(
        protected readonly db: AbstractDbAdapter,
        private readonly mana: ManaService,
        private readonly bills: BillService,
    ) {
        super(db);
    }

    async list(page: number, status?: AdminPaymentStatus): Promise<AdminPaymentList> {
        const current = Math.max(1, Math.floor(page) || 1);
        //-- the newest page × size of each kind holds every row of the merged page
        const limit = current * ADMIN_PAYMENTS_PER_PAGE;
        const manaStatus = status && MANA_STATUS[status];
        const billStatus = status && BILL_STATUS[status];
        const [purchases, attempts] = await Promise.all([
            !status || manaStatus
                ? this.db.use(ManaPurchase).getMany(manaStatus ? { _eq: { status: manaStatus } } : {}, { order: [{ createdAt: "desc" }], limit, page: 1 })
                : { total: 0, records: [] },
            !status || billStatus
                ? this.db.use(BillPaymentAttempt).getMany(billStatus ? { _eq: { status: billStatus } } : {}, { order: [{ createdAt: "desc" }], limit, page: 1 })
                : { total: 0, records: [] },
        ]);

        const merged = [
            ...purchases.records.map((purchase) => ({ at: purchase.createdAt, purchase, attempt: undefined })),
            ...attempts.records.map((attempt) => ({ at: attempt.createdAt, purchase: undefined, attempt })),
        ]
            .sort((a, b) => b.at - a.at)
            .slice((current - 1) * ADMIN_PAYMENTS_PER_PAGE, limit);

        const tenantIds = [...new Set(merged.map((row) => String((row.purchase || row.attempt)!.tenantId)))];
        const userIds = [...new Set(merged.flatMap((row) => (row.purchase?.userId ? [row.purchase.userId] : [])))];
        const billIds = [...new Set(merged.flatMap((row) => (row.attempt ? [String(row.attempt.billId)] : [])))];
        const [tenants, users, bills] = await Promise.all([
            tenantIds.length ? this.db.use(Tenant).getByIds(tenantIds, { projection: ["id", "name"] }) : [],
            userIds.length ? this.db.use(User).getByIds(userIds, { projection: ["id", "email"] }) : [],
            billIds.length ? this.db.use(TenantBill).getByIds(billIds, { projection: ["id", "number"] }) : [],
        ]);
        const tenantName = new Map(tenants.map((tenant) => [String(tenant.id), tenant.name]));
        const email = new Map(users.map((user) => [String(user.id), user.email]));
        const billNumber = new Map(bills.map((bill) => [String(bill.id), bill.number]));

        const payments = merged.map(({ purchase, attempt }): AdminPaymentRow => {
            if (purchase) {
                const tenantId = String(purchase.tenantId);
                return {
                    id: purchase.id,
                    type: AdminPaymentType.MANA,
                    status: FROM_MANA[purchase.status],
                    tenantId,
                    tenantName: tenantName.get(tenantId) || "",
                    ...(purchase.userId && email.has(purchase.userId) && { paidBy: email.get(purchase.userId) }),
                    mana: purchase.mana,
                    amount: purchase.totalQuote,
                    currency: purchase.currency,
                    paymentRef: purchase.paymentRef,
                    createdAt: purchase.createdAt,
                    ...(purchase.paidAt && { paidAt: purchase.paidAt }),
                    ...(purchase.acceptedBy && { acceptedBy: purchase.acceptedBy }),
                };
            }
            const row = attempt!;
            const tenantId = String(row.tenantId);
            const billId = String(row.billId);
            return {
                id: row.id,
                type: AdminPaymentType.BILL,
                status: FROM_BILL[row.status],
                tenantId,
                tenantName: tenantName.get(tenantId) || "",
                billId,
                ...(billNumber.has(billId) && { billNumber: billNumber.get(billId) }),
                method: row.method,
                amount: row.amount,
                currency: row.currency,
                ...(row.paymentRef && { paymentRef: row.paymentRef }),
                createdAt: row.createdAt,
                ...(row.paidAt && { paidAt: row.paidAt }),
                ...(row.byAdmin && { acceptedBy: row.byAdmin }),
            };
        });
        return { payments, total: purchases.total + attempts.total, page: current };
    }

    async accept(type: AdminPaymentType, id: string, admin: string) {
        if (type === AdminPaymentType.MANA) return await this.mana.accept(id, admin);
        if (type === AdminPaymentType.BILL) return await this.bills.acceptAttempt(id, admin);
        throw Errors.BAD_USER_INPUT("Unknown payment type");
    }
}
