import { describe, expect, it } from "vitest";

import type { AbstractLogger } from "@clairejs/core";
import type { AbstractDbAdapter } from "@clairejs/orm";
import { ManaPurchase, ManaPurchaseStatus, manaQuote, Tenant } from "common";

import type { BillingSetupService } from "../src/services/billing-setup-service";
import { byPriority } from "../src/services/company-settings-service";
import { ManaService } from "../src/services/mana-service";
import type { PaymentGateway } from "../src/services/payment-gateway";
import type { PlatformTokenService } from "../src/services/platform-token-service";
import type { AgentWakeService } from "../src/services/realtime/agent-wake-service";
import type { RealtimeEventService } from "../src/services/realtime/realtime-event-service";
import type { SystemSettingService } from "../src/services/system-setting-service";
import type { VatInvoiceService } from "../src/services/vat-invoice-service";

type Row = Record<string, unknown> & { id: string };
type Where = { _eq?: Record<string, unknown> };

const matches = (row: Row, where?: Where) => Object.entries(where?._eq || {}).every(([key, value]) => (value === undefined ? row[key] === undefined : row[key] === value));

//-- just what ManaService.applyPaid and sync use
const fakeDb = (tables: Map<unknown, Row[]>) =>
    ({
        use: (model: unknown) => {
            const rows = tables.get(model) || [];
            return {
                getOne: async (where: Where) => rows.find((row) => matches(row, where)),
                getById: async (id: string) => rows.find((row) => row.id === id),
                getRecords: async (where: Where) => rows.filter((row) => matches(row, where)),
                updateById: async (id: string, update: Record<string, unknown>) => Object.assign(rows.find((row) => row.id === id) || {}, update),
                updateMany: async (where: Where, update: Record<string, unknown>) => rows.filter((row) => matches(row, where)).forEach((row) => Object.assign(row, update)),
            };
        },
    }) as unknown as AbstractDbAdapter;

const setup = () => {
    const tenant: Row = { id: "t1", manaBought: 5000, manaUsed: 1200 };
    const purchases: Row[] = [
        { id: "p0", tenantId: "t1", mana: 5000, status: ManaPurchaseStatus.PAID, paymentRef: "OLD", syncedAt: 1 },
        { id: "p1", tenantId: "t1", mana: 10000, status: ManaPurchaseStatus.PENDING, paymentRef: "AF8K2M9Q" },
    ];
    const budgets: number[] = [];
    const invoices: string[] = [];
    const signalled: string[] = [];
    const service = new ManaService(
        fakeDb(new Map<unknown, Row[]>([[Tenant, [tenant]], [ManaPurchase, purchases]])),
        { info: () => undefined, warn: () => undefined } as unknown as AbstractLogger,
        {} as PaymentGateway,
        {} as BillingSetupService,
        { getSettings: async () => undefined } as unknown as SystemSettingService,
        {
            configured: true,
            syncBudget: async (t: { manaBought?: number }) => void budgets.push(t.manaBought || 0),
            refreshUsed: async () => undefined,
        } as unknown as PlatformTokenService,
        { publish: async () => undefined } as unknown as RealtimeEventService,
        { issueFor: async (input: { refId: string }) => void invoices.push(input.refId) } as unknown as VatInvoiceService,
        { configChanged: async (target: { tenantId?: string }) => void signalled.push(target.tenantId || "") } as unknown as AgentWakeService,
    );
    return { tenant, purchases, budgets, invoices, signalled, service };
};

describe("a mana purchase paid", () => {
    it("adds its mana once, even when the payment service calls back twice", async () => {
        const { tenant, purchases, budgets, invoices, signalled, service } = setup();
        expect(await service.applyPaid("AF8K2M9Q", 1000)).toBe(true);
        expect(await service.applyPaid("AF8K2M9Q", 2000)).toBe(true);
        expect(tenant.manaBought).toBe(15000);
        expect(purchases[1]).toMatchObject({ status: ManaPurchaseStatus.PAID, paidAt: 1000 });
        expect(budgets).toEqual([15000, 15000]);
        expect(purchases[1].syncedAt).toBeDefined();
        //-- one VAT invoice for the purchase
        expect(invoices).toEqual(["mana-p1"]);
        //-- the company's agents are told their config changed (what was bought), each time it is counted
        expect(signalled.length).toBeGreaterThan(0);
        expect(new Set(signalled)).toEqual(new Set(["t1"]));
    });

    it("ignores a reference that is not a mana purchase", async () => {
        const { tenant, service } = setup();
        expect(await service.applyPaid("SOMETHING-ELSE")).toBe(false);
        expect(tenant.manaBought).toBe(5000);
    });
});

describe("a mana purchase accepted by an admin", () => {
    it("is credited like a paid callback and records who accepted it", async () => {
        const { tenant, purchases, invoices, service } = setup();
        await service.accept("p1", "root@tamidi.com");
        expect(purchases[1]).toMatchObject({ status: ManaPurchaseStatus.PAID, acceptedBy: "root@tamidi.com" });
        expect(tenant.manaBought).toBe(15000);
        expect(invoices).toEqual(["mana-p1"]);
    });

    it("refuses one already paid", async () => {
        const { service } = setup();
        await expect(service.accept("p0", "root@tamidi.com")).rejects.toThrow("Already paid");
    });
});

describe("a pack's price", () => {
    it("is rounded up to 1,000 VND with VAT on top", () => {
        expect(manaQuote(10, 26000, 8)).toEqual({ amount: 260000, vat: 20800, total: 280800 });
        expect(manaQuote(1, 25550, 8)).toEqual({ amount: 26000, vat: 2080, total: 28080 });
    });
});

describe("the order of use", () => {
    it("follows priority; providers without one come last, oldest first", () => {
        const order = byPriority([
            { type: "C", createdAt: 3 },
            { type: "B", priority: 1, createdAt: 1 },
            { type: "A", priority: 0, createdAt: 2 },
            { type: "D", createdAt: 0 },
        ]).map((provider) => provider.type);
        expect(order).toEqual(["A", "B", "D", "C"]);
    });
});

describe("the balance refreshed on request", () => {
    const refreshing = (refreshUsed: (tenantId: string) => Promise<unknown>, configured = true) => {
        const tenant: Row = { id: "t1", manaBought: 5000, manaUsed: 1200 };
        const published: string[] = [];
        const service = new ManaService(
            fakeDb(new Map<unknown, Row[]>([[Tenant, [tenant]]])),
            { info: () => undefined, warn: () => undefined } as unknown as AbstractLogger,
            {} as PaymentGateway,
            {} as BillingSetupService,
            {} as SystemSettingService,
            { configured, refreshUsed } as unknown as PlatformTokenService,
            { publish: async (_tenantId: string, type: string) => void published.push(type) } as unknown as RealtimeEventService,
            {} as VatInvoiceService,
            { configChanged: async () => undefined } as unknown as AgentWakeService,
        );
        //-- the rest of info() (packs, payments) isn't what this is about
        service.info = async (t) => ({ manaBought: t.manaBought || 0, manaLeft: (t.manaBought || 0) - (t.manaUsed || 0) }) as Awaited<ReturnType<ManaService["info"]>>;
        return { tenant, published, service };
    };

    it("reads the spend now, saves it and answers with the new balance", async () => {
        const { tenant, published, service } = refreshing(async () => {
            tenant.manaUsed = 3400;
            return 3400;
        });
        const info = await service.refresh(tenant as unknown as Tenant);
        expect(info.manaLeft).toBe(1600);
        expect(published).toEqual(["MANA"]);
    });

    it("says so when LiteLLM can't be read, and changes nothing", async () => {
        const { LitellmError } = await import("../src/services/litellm-client");
        const { tenant, published, service } = refreshing(async () => {
            throw new LitellmError("down", 502);
        });
        await expect(service.refresh(tenant as unknown as Tenant)).rejects.toMatchObject({ name: "PLATFORM_TOKENS_UNAVAILABLE" });
        expect(tenant.manaUsed).toBe(1200);
        expect(published).toEqual([]);
    });

    it("isn't offered without platform tokens", async () => {
        const { tenant, service } = refreshing(async () => 0, false);
        await expect(service.refresh(tenant as unknown as Tenant)).rejects.toMatchObject({ name: "PLATFORM_TOKENS_UNAVAILABLE" });
    });
});
