import type { AbstractLogger } from "@clairejs/core";
import type { AbstractDbAdapter } from "@clairejs/orm";
import { describe, expect, it, vi } from "vitest";

import { Agent, MemoryEmbedSource, MemoryMove, MemoryMoveStatus, MemoryProvider, MemorySetting, Tenant } from "common";

import { LOCAL_EMBED_FIELDS, settingKeyOf, type SettingFields } from "../src/helpers/memory-setting";
import type { ActivityService } from "../src/services/activity-service";
import { MemoryMoveService } from "../src/services/memory-move-service";
import { MemorySettingService } from "../src/services/memory-setting-service";
import type { MemoryStorageService, MemoryTarget } from "../src/services/memory-storage-service";
import { RealtimeEventService } from "../src/services/realtime/realtime-event-service";

type Row = Record<string, unknown> & { id: string };
type Condition = Record<string, unknown>;

//-- just enough of the ORM: _and / _or / _eq / _lt / _in, null clears a field
const matches = (row: Row, condition: Condition): boolean =>
    Object.entries(condition).every(([op, value]) => {
        if (op === "_and") return (value as Condition[]).every((part) => matches(row, part));
        if (op === "_or") return (value as Condition[]).some((part) => matches(row, part));
        return Object.entries(value as Record<string, unknown>).every(([field, expected]) =>
            op === "_eq" ? row[field] === expected : op === "_lt" ? Number(row[field]) < Number(expected) : op === "_in" ? (expected as unknown[]).includes(row[field]) : false,
        );
    });

const fakeDb = (tables: Map<unknown, Row[]>) => {
    let next = 0;
    const repo = (model: unknown) => {
        if (!tables.has(model)) tables.set(model, []);
        const rows = tables.get(model)!;
        const apply = (row: Row, update: Record<string, unknown>) =>
            Object.entries(update).forEach(([key, value]) => (value === null ? delete row[key] : (row[key] = value)));
        return {
            getById: async (id: string) => rows.find((row) => row.id === id),
            getOne: async (condition: Condition) => rows.find((row) => matches(row, condition)),
            getRecords: async (condition: Condition) => rows.filter((row) => matches(row, condition)),
            createOne: async (values: Record<string, unknown>) => {
                const row = { id: `new-${++next}`, createdAt: Date.now(), ...values };
                rows.push(row);
                return row;
            },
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

const OPENAI = { embedSource: MemoryEmbedSource.PROVIDER, embedProvider: "OPENAI", embedModel: "text-embedding-3-small", embedDim: 1536 };
const AWS = { provider: MemoryProvider.AWS, bucket: "acme-memory", location: "ap-southeast-1", principal: "arn:aws:iam::123456789012:role/agent-memory" };

const record = (id: string, fields: SettingFields, extra: Record<string, unknown> = {}): Row => ({ id, tenantId: "t1", settingKey: settingKeyOf(fields), ...fields, ...extra });

const setup = (options: { agentSetting?: Row; moveOverrides?: Partial<Row>; copy?: MemoryStorageService["copyAgentFolder"] } = {}) => {
    const platformLocal = record("s-platform", { provider: MemoryProvider.PLATFORM, ...LOCAL_EMBED_FIELDS });
    const awsLocal = record("s-aws", { ...AWS, ...LOCAL_EMBED_FIELDS }, { stackId: "stack-1", connectionHash: "hash-1", verifiedAt: 5 });
    const agentSetting = options.agentSetting ?? platformLocal;
    const settings = [platformLocal, awsLocal, ...(agentSetting === platformLocal ? [] : [agentSetting])];

    const tenant: Row = { id: "t1", memorySettingId: "s-aws", memoryExternalId: "ext" };
    const agent: Row = { id: "a1", tenantId: "t1", name: "Bao", memorySettingId: agentSetting.id };
    const move: Row = {
        id: "m1",
        tenantId: "t1",
        agentId: "a1",
        status: MemoryMoveStatus.COPYING,
        deleteSource: true,
        fromSettingId: agentSetting.id,
        toSettingId: "s-aws",
        copiedObjects: 0,
        copiedBytes: 0,
        createdAt: 1,
        ...options.moveOverrides,
    };
    const tables = new Map<unknown, Row[]>([
        [Tenant, [tenant]],
        [Agent, [agent]],
        [MemorySetting, settings],
        [MemoryMove, [move]],
    ]);
    const db = fakeDb(tables);
    const storage = {
        targetFor: (_tenant: unknown, side: { provider?: string }) => ({ provider: side.provider, bucket: "b", region: "r", root: "", roleArn: "r", tenantId: "t1" }) as MemoryTarget,
        copyAgentFolder: vi.fn(options.copy ?? (async () => ({ copiedObjects: 3, copiedBytes: 100, cursor: "snapshots/v1.json", done: true }))),
        purgePlatformAgent: vi.fn(async () => true),
    };
    const settingService = new MemorySettingService(db, storage as unknown as MemoryStorageService);
    const service = new MemoryMoveService(db, logger, storage as unknown as MemoryStorageService, settingService, activity, { publish: async () => undefined } as unknown as RealtimeEventService);
    return { service, settingService, storage, tenant, agent, move, tables };
};

describe("moving an agent's memory", () => {
    it("copies its folder, points it at the default storage, then deletes the platform copy", async () => {
        const { service, storage, agent, move } = setup();
        await service.run("m1", 10_000);

        expect(storage.copyAgentFolder).toHaveBeenCalledTimes(1);
        expect(storage.copyAgentFolder.mock.calls[0][2]).toBe("a1");
        expect(move).toMatchObject({ status: MemoryMoveStatus.DONE, copiedObjects: 3, copiedBytes: 100 });
        expect(move.leaseUntil).toBeUndefined();
        //-- same embedding model as the default: the default's record itself
        expect(agent.memorySettingId).toBe("s-aws");
        expect(storage.purgePlatformAgent.mock.calls).toEqual([["t1", "a1"]]);
        //-- the agent is what the activity is about, not who acted: an agent that acted can no longer be deleted
        const logged = vi.mocked(activity.log).mock.calls.map(([entry]) => entry);
        expect(logged.at(-1)).toMatchObject({ verb: "moved memory of", objectType: "AGENT", objectId: "a1" });
        expect(logged.every((entry) => entry.agentId === undefined)).toBe(true);
    });

    it("keeps the agent's own embedding model: a record with the new storage and its model, connected like the default", async () => {
        const agentSetting = record("s-platform-openai", { provider: MemoryProvider.PLATFORM, ...OPENAI });
        const { service, agent, tables } = setup({ agentSetting });
        await service.run("m1", 10_000);

        const settings = tables.get(MemorySetting)!;
        const moved = settings.find((row) => row.id === agent.memorySettingId)!;
        expect(moved).toMatchObject({ ...AWS, ...OPENAI, stackId: "stack-1", connectionHash: "hash-1", verifiedAt: 5 });
        expect(moved.id).not.toBe("s-aws");
    });

    it("never deletes in the company's own bucket", async () => {
        const agentSetting = record("s-aws-old", { ...AWS, bucket: "old-memory", ...LOCAL_EMBED_FIELDS }, { verifiedAt: 1 });
        const { service, storage, agent } = setup({ agentSetting });
        await service.run("m1", 10_000);

        expect(agent.memorySettingId).toBe("s-aws");
        expect(storage.purgePlatformAgent).not.toHaveBeenCalled();
    });

    it("stops as FAILED and leaves the agent on its storage when the copy fails", async () => {
        const { service, agent, move } = setup({
            copy: async () => {
                throw new Error("Access Denied");
            },
        });
        await service.run("m1", 10_000);

        expect(move).toMatchObject({ status: MemoryMoveStatus.FAILED, error: "Access Denied" });
        expect(agent.memorySettingId).toBe("s-platform");
    });

    it("continues from the cursor when a run runs out of time", async () => {
        const { service, storage, move } = setup({ moveOverrides: { cursor: "ops/000010.jsonl" }, copy: async () => ({ copiedObjects: 1, copiedBytes: 10, cursor: "ops/000011.jsonl", done: false }) });
        await service.run("m1", 10);

        expect(storage.copyAgentFolder.mock.calls[0][3]).toBe("ops/000010.jsonl");
        expect(move).toMatchObject({ status: MemoryMoveStatus.COPYING, cursor: "ops/000011.jsonl" });
    });

    it("doesn't switch a move cancelled while it was copying", async () => {
        const holder: { move?: Row } = {};
        const { service, agent, move } = setup({
            copy: async () => {
                holder.move!.status = MemoryMoveStatus.CANCELLED;
                return { copiedObjects: 1, copiedBytes: 1, cursor: undefined, done: true };
            },
        });
        holder.move = move;
        await service.run("m1", 10_000);

        expect(agent.memorySettingId).toBe("s-platform");
        expect(move.status).toBe(MemoryMoveStatus.CANCELLED);
    });

    it("hides a finished move's notice once dismissed, for good", async () => {
        const { service, tenant, agent, move } = setup({ moveOverrides: { status: MemoryMoveStatus.DONE, finishedAt: 2 } });
        const view = () => service.agentMemory(tenant as unknown as Tenant, agent as unknown as Agent);

        expect((await view()).move?.status).toBe(MemoryMoveStatus.DONE);
        await service.dismiss(agent as unknown as Agent);
        expect(move.dismissedAt).toBeDefined();
        expect((await view()).move).toBeUndefined();
    });

    it("can't dismiss a move that hasn't finished", async () => {
        const { service, agent } = setup();
        await expect(service.dismiss(agent as unknown as Agent)).rejects.toMatchObject({ name: "BAD_USER_INPUT" });
    });

    it("leaves a move another run holds alone", async () => {
        const { service, storage } = setup({ moveOverrides: { leaseUntil: Date.now() + 60_000 } });
        await service.run("m1", 10_000);
        expect(storage.copyAgentFolder).not.toHaveBeenCalled();
    });
});

describe("the company's memory setting", () => {
    it("writes nothing when a save changes nothing", async () => {
        const { settingService, tenant, tables } = setup();
        const before = tables.get(MemorySetting)!.length;
        const result = await settingService.changeDefault(tenant as unknown as Tenant, { storage: AWS });

        expect(result.changed).toBe(false);
        expect(tenant.memorySettingId).toBe("s-aws");
        expect(tables.get(MemorySetting)!.length).toBe(before);
    });

    it("reuses the company's record with the same values instead of creating one", async () => {
        const { settingService, tenant, tables } = setup();
        const before = tables.get(MemorySetting)!.length;
        const result = await settingService.changeDefault(tenant as unknown as Tenant, { storage: { provider: MemoryProvider.PLATFORM } });

        expect(result.changed).toBe(true);
        expect(tenant.memorySettingId).toBe("s-platform");
        expect(tables.get(MemorySetting)!.length).toBe(before);
    });

    it("creates a record for new values, and agents keep theirs", async () => {
        const { settingService, tenant, agent, tables } = setup();
        await settingService.changeDefault(tenant as unknown as Tenant, { embedding: OPENAI });

        const created = tables.get(MemorySetting)!.find((row) => row.id === tenant.memorySettingId)!;
        expect(created).toMatchObject({ ...AWS, ...OPENAI });
        expect(agent.memorySettingId).toBe("s-platform");
    });

    it("gives the first chosen storage to agents set up before there was one, with their own model", async () => {
        const noStorage = record("s-none-openai", { ...OPENAI });
        const { settingService, tenant, agent, tables } = setup({ agentSetting: noStorage });
        tenant.memorySettingId = noStorage.id;
        await settingService.changeDefault(tenant as unknown as Tenant, { storage: { provider: MemoryProvider.PLATFORM } });

        const adopted = tables.get(MemorySetting)!.find((row) => row.id === agent.memorySettingId)!;
        expect(adopted).toMatchObject({ provider: MemoryProvider.PLATFORM, ...OPENAI });
    });
});
