import type { AbstractLogger } from "@clairejs/core";
import type { AbstractDbAdapter } from "@clairejs/orm";
import { describe, expect, it, vi } from "vitest";

import { MemoryMove, MemoryMoveStatus, MemoryProvider, Tenant } from "common";

import type { ActivityService } from "../src/services/activity-service";
import { MemoryMoveService } from "../src/services/memory-move-service";
import type { MemoryStorageService, MemoryTarget } from "../src/services/memory-storage-service";

type Row = Record<string, unknown> & { id: string };
type Condition = Record<string, unknown>;

//-- just enough of the ORM for the move: _and / _or / _eq / _lt / _in, null clears a field
const matches = (row: Row, condition: Condition): boolean =>
    Object.entries(condition).every(([op, value]) => {
        if (op === "_and") return (value as Condition[]).every((part) => matches(row, part));
        if (op === "_or") return (value as Condition[]).some((part) => matches(row, part));
        return Object.entries(value as Record<string, unknown>).every(([field, expected]) =>
            op === "_eq" ? row[field] === expected : op === "_lt" ? Number(row[field]) < Number(expected) : op === "_in" ? (expected as unknown[]).includes(row[field]) : false,
        );
    });

const fakeDb = (tables: Map<unknown, Row[]>) => {
    const repo = (model: unknown) => {
        const rows = tables.get(model) ?? [];
        const apply = (row: Row, update: Record<string, unknown>) =>
            Object.entries(update).forEach(([key, value]) => (value === null ? delete row[key] : (row[key] = value)));
        return {
            getById: async (id: string) => rows.find((row) => row.id === id),
            getOne: async (condition: Condition) => rows.find((row) => matches(row, condition)),
            getRecords: async (condition: Condition) => rows.filter((row) => matches(row, condition)),
            updateById: async (id: string, update: Record<string, unknown>) => {
                const row = rows.find((other) => other.id === id);
                row && apply(row, update);
            },
            updateMany: async (condition: Condition, update: Record<string, unknown>) => {
                const hit = rows.filter((row) => matches(row, condition));
                hit.forEach((row) => apply(row, update));
                return hit.map((row) => ({ id: row.id }));
            },
        };
    };
    return { use: repo } as unknown as AbstractDbAdapter;
};

const logger = { warn: () => undefined, info: () => undefined, debug: () => undefined } as unknown as AbstractLogger;
const activity = { log: vi.fn(async () => undefined) } as unknown as ActivityService;

const target = (provider: MemoryProvider): MemoryTarget => ({ provider: provider as MemoryProvider.PLATFORM, bucket: provider, region: "ap-southeast-1", root: "", roleArn: "r", tenantId: "t1" });

const setup = (overrides: Partial<Row> = {}, copy?: MemoryStorageService["copyAgentFolder"]) => {
    const tenant: Row = { id: "t1", memoryProvider: MemoryProvider.PLATFORM, memoryExternalId: "ext", memoryUsageBytes: 5 };
    const move: Row = {
        id: "m1",
        tenantId: "t1",
        status: MemoryMoveStatus.COPYING,
        deleteSource: true,
        fromProvider: MemoryProvider.PLATFORM,
        toProvider: MemoryProvider.AWS,
        toBucket: "acme-memory",
        toLocation: "ap-southeast-1",
        toPrincipal: "arn:aws:iam::123456789012:role/agent-memory",
        toStackId: "stack-1",
        toConnectionHash: "hash-1",
        agentIds: ["a1", "a2"],
        agentIndex: 0,
        copiedObjects: 0,
        copiedBytes: 0,
        createdAt: 1,
        ...overrides,
    };
    const tables = new Map<unknown, Row[]>([
        [Tenant, [tenant]],
        [MemoryMove, [move]],
    ]);
    const storage = {
        targetFor: (_tenant: unknown, side: { provider?: string }) => target(side.provider as MemoryProvider),
        copyAgentFolder: vi.fn(copy ?? (async () => ({ copiedObjects: 3, copiedBytes: 100, cursor: undefined, done: true }))),
        purgePlatformAgent: vi.fn(async () => true),
    };
    const service = new MemoryMoveService(fakeDb(tables), logger, storage as unknown as MemoryStorageService, activity);
    return { service, storage, tenant, move };
};

describe("memory move", () => {
    it("copies every agent folder, switches the company to the destination, then deletes the platform copy", async () => {
        const { service, storage, tenant, move } = setup();
        await service.run("m1", 10_000);

        expect(storage.copyAgentFolder).toHaveBeenCalledTimes(2);
        expect(move).toMatchObject({ status: MemoryMoveStatus.DONE, agentIndex: 2, copiedObjects: 6, copiedBytes: 200 });
        expect(move.leaseUntil).toBeUndefined();
        expect(tenant).toMatchObject({
            memoryProvider: MemoryProvider.AWS,
            memoryBucket: "acme-memory",
            memoryPrincipal: "arn:aws:iam::123456789012:role/agent-memory",
            memoryStackId: "stack-1",
            memoryConnectionHash: "hash-1",
        });
        expect(tenant.memoryUsageBytes).toBeUndefined();
        expect(storage.purgePlatformAgent.mock.calls).toEqual([
            ["t1", "a1"],
            ["t1", "a2"],
        ]);
    });

    it("never deletes in the tenant's own bucket", async () => {
        const { service, storage, tenant } = setup({ fromProvider: MemoryProvider.AWS, toProvider: MemoryProvider.PLATFORM, deleteSource: true });
        await service.run("m1", 10_000);

        expect(tenant.memoryProvider).toBe(MemoryProvider.PLATFORM);
        expect(storage.purgePlatformAgent).not.toHaveBeenCalled();
    });

    it("stops as FAILED and keeps the company on its storage when a copy fails", async () => {
        const { service, tenant, move } = setup({}, async () => {
            throw new Error("Access Denied");
        });
        await service.run("m1", 10_000);

        expect(move).toMatchObject({ status: MemoryMoveStatus.FAILED, error: "Access Denied", agentIndex: 0 });
        expect(tenant.memoryProvider).toBe(MemoryProvider.PLATFORM);
    });

    it("continues from the cursor when a run runs out of time", async () => {
        const { service, storage, move } = setup({ cursor: "ops/000010.jsonl" }, async () => ({ copiedObjects: 1, copiedBytes: 10, cursor: "ops/000011.jsonl", done: false }));
        await service.run("m1", 10);

        expect(storage.copyAgentFolder.mock.calls[0][3]).toBe("ops/000010.jsonl");
        expect(move).toMatchObject({ status: MemoryMoveStatus.COPYING, agentIndex: 0, cursor: "ops/000011.jsonl" });
    });

    it("doesn't switch a move cancelled while it was copying", async () => {
        const { service, tenant, move } = setup({}, async () => {
            move.status = MemoryMoveStatus.CANCELLED;
            return { copiedObjects: 1, copiedBytes: 1, cursor: undefined, done: true };
        });
        await service.run("m1", 10_000);

        expect(tenant.memoryProvider).toBe(MemoryProvider.PLATFORM);
        expect(move.status).toBe(MemoryMoveStatus.CANCELLED);
    });

    it("leaves a move another run holds alone", async () => {
        const { service, storage } = setup({ leaseUntil: Date.now() + 60_000 });
        await service.run("m1", 10_000);
        expect(storage.copyAgentFolder).not.toHaveBeenCalled();
    });
});
