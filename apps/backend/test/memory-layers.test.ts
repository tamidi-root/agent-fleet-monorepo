import type { AbstractDbAdapter } from "@clairejs/orm";
import { beforeEach, describe, expect, it } from "vitest";

import { Agent, AgentSignalKind, AgentStatus, type Envelope, MemoryLayer, Project, Role, type Tenant } from "common";

import type { AgentKeyService } from "../src/services/agent-key-service";
import type { AgentCaller } from "../src/services/agent-loop-service";
import { layerFolder, MemoryLayerService } from "../src/services/memory-layer-service";
import type { MemorySettingService } from "../src/services/memory-setting-service";
import type { MemoryStorageService, MemoryTarget } from "../src/services/memory-storage-service";
import type { AgentWakeService } from "../src/services/realtime/agent-wake-service";

type Row = Record<string, unknown> & { id: string };
type Condition = Record<string, unknown>;

//-- just enough of the ORM: _and / _or / _eq (undefined: the field is missing) / _lt
const matches = (row: Row, condition: Condition): boolean =>
    Object.entries(condition).every(([op, value]) => {
        if (op === "_and") return (value as Condition[]).every((part) => matches(row, part));
        if (op === "_or") return (value as Condition[]).some((part) => matches(row, part));
        return Object.entries(value as Record<string, unknown>).every(([field, expected]) => {
            if (op === "_eq") return row[field] === expected;
            if (op === "_lt") return row[field] !== undefined && Number(row[field]) < Number(expected);
            return false;
        });
    });

const fakeDb = (tables: Map<unknown, Row[]>) => {
    let next = 0;
    const repo = (model: unknown) => {
        if (!tables.has(model)) tables.set(model, []);
        const rows = tables.get(model)!;
        return {
            getById: async (id: string) => rows.find((row) => row.id === id),
            getOne: async (condition: Condition) => rows.find((row) => matches(row, condition)),
            getRecords: async (condition: Condition) => rows.filter((row) => matches(row, condition)),
            createOne: async (values: Record<string, unknown>) => {
                const row = { id: `row-${++next}`, ...values };
                rows.push(row);
                return row;
            },
            updateById: async (id: string, update: Record<string, unknown>) => {
                const row = rows.find((other) => other.id === id);
                if (row) Object.assign(row, update);
            },
            updateOne: async (condition: Condition, update: Record<string, unknown>) => {
                const row = rows.find((other) => matches(other, condition));
                if (row) Object.assign(row, update);
                return row && { id: row.id };
            },
            deleteMany: async (condition: Condition) => {
                for (let at = rows.length - 1; at >= 0; at--) if (matches(rows[at], condition)) rows.splice(at, 1);
            },
        };
    };
    return { use: repo } as unknown as AbstractDbAdapter;
};

const envelope = (nonce: string) => ({ v: 1, nonce, wraps: [] }) as unknown as Envelope;
const tenant = { id: "t1" } as Tenant;
const target = { provider: "PLATFORM", bucket: "b", region: "r", root: "tenants/t1/", roleArn: "local", tenantId: "t1" } as MemoryTarget;
const agent = (id: string, role: Role, createdAt = 1) => ({ id, name: id, role, tenantId: "t1", status: AgentStatus.AVAILABLE, createdAt }) as unknown as Row;
const caller = (id: string) => ({ agent: rows(Agent).find((row) => row.id === id), tenant }) as unknown as AgentCaller;

let tables: Map<unknown, Row[]>;
let objects: Map<string, string>;
let signals: [string, AgentSignalKind][];
let storageWorks: boolean;
let service: MemoryLayerService;
const rows = (model: unknown) => tables.get(model) ?? [];

beforeEach(() => {
    tables = new Map();
    objects = new Map();
    signals = [];
    storageWorks = true;
    tables.set(Agent, [agent("sec", Role.SECRETARY), agent("pm", Role.PROJECT_MANAGER), agent("eng", Role.ENGINEER), agent("eng2", Role.ENGINEER)]);
    tables.set(Project, [{ id: "p1", tenantId: "t1", pmId: "pm", engineerIds: ["eng"] }]);
    const settings = { defaultOf: async () => ({}), targetOf: () => (storageWorks ? target : undefined) } as unknown as MemorySettingService;
    const storage = {
        createIfAbsent: async (_: MemoryTarget, folder: string, key: string, body: string) => {
            const path = `${folder}/${key}`;
            if (objects.has(path)) return false;
            objects.set(path, body);
            return true;
        },
        presignMany: async (_: MemoryTarget, folder: string, method: string, keys: string[]) => keys.map((key) => ({ key, url: `${method} ${folder}/${key}` })),
        presign: async (_: MemoryTarget, folder: string, method: string, key: string) => ({ url: `${method} ${folder}/${key}`, expiresAt: 1 }),
    } as unknown as MemoryStorageService;
    const wake = { signal: async (agentId: string, kind: AgentSignalKind) => void signals.push([agentId, kind]) } as unknown as AgentWakeService;
    const keys = { writersOf: async (_: string, agentId: string) => [{ id: `key-${agentId}` }] } as unknown as AgentKeyService;
    service = new MemoryLayerService(fakeDb(tables), settings, storage, wake, keys);
});

describe("the layers an agent reads", () => {
    it("are the company's for everyone, and a project's for its team and the secretary", async () => {
        const of = async (id: string) => (await service.forAgent(caller(id))).layers.map((layer) => layer.projectId ?? "company");
        expect(await of("sec")).toEqual(["company", "p1"]);
        expect(await of("pm")).toEqual(["company", "p1"]);
        expect(await of("eng")).toEqual(["company", "p1"]);
        expect(await of("eng2")).toEqual(["company"]);
    });

    it("say who writes and who keeps the snapshots", async () => {
        const layers = async (id: string) => Object.fromEntries((await service.forAgent(caller(id))).layers.map((layer) => [layer.projectId ?? "company", [layer.writes, layer.compacts]]));
        expect(await layers("sec")).toEqual({ company: [true, true], p1: [true, false] });
        expect(await layers("pm")).toEqual({ company: [false, false], p1: [true, true] });
        expect(await layers("eng")).toEqual({ company: [false, false], p1: [false, false] });
    });

    it("leave a project's snapshots to the secretary while it has no PM", async () => {
        tables.set(Project, [{ id: "p1", tenantId: "t1", engineerIds: ["eng"] }]);
        const p1 = (await service.forAgent(caller("sec"))).layers.find((layer) => layer.projectId === "p1");
        expect([p1?.writes, p1?.compacts]).toEqual([true, true]);
    });

    it("list their readers, for sealing a new key", async () => {
        const { layers } = await service.forAgent(caller("sec"));
        expect(layers.find((layer) => !layer.projectId)?.readers).toEqual(["sec", "pm", "eng", "eng2"]);
        expect(layers.find((layer) => layer.projectId === "p1")?.readers).toEqual(["sec", "pm", "eng"]);
    });

    it("are not ready without the company's storage", async () => {
        storageWorks = false;
        expect((await service.forAgent(caller("sec"))).ready).toBe(false);
    });
});

describe("a layer's key", () => {
    it("is set once: a writer that comes second gets the first one back", async () => {
        expect(await service.setKey(caller("pm"), "p1", envelope("first"))).toEqual(envelope("first"));
        expect(await service.setKey(caller("sec"), "p1", envelope("second"))).toEqual(envelope("first"));
        expect(rows(MemoryLayer)).toHaveLength(1);
    });

    it("is never set by an agent that doesn't write the layer", async () => {
        await expect(service.setKey(caller("eng"), "p1", envelope("x"))).rejects.toThrow();
        await expect(service.setKey(caller("pm"), undefined, envelope("x"))).rejects.toThrow();
    });
});

describe("adding ops", () => {
    beforeEach(async () => {
        await service.setKey(caller("pm"), "p1", envelope("k"));
    });

    it("numbers each batch after the last and wakes the other readers", async () => {
        expect(await service.append(caller("pm"), "p1", "a")).toBe(1);
        expect(await service.append(caller("sec"), "p1", "b")).toBe(2);
        expect(objects.get("projects/p1/ops/1.jsonl")).toBe("a");
        expect(objects.get("projects/p1/ops/2.jsonl")).toBe("b");
        expect(rows(MemoryLayer)[0].seq).toBe(2);
        expect(signals.filter(([, kind]) => kind === AgentSignalKind.MEMORY).map(([id]) => id)).toEqual(["sec", "eng", "pm", "eng"]);
    });

    it("never overwrites a batch another writer stored first", async () => {
        //-- a writer stored ops/1 and stopped before the number moved on
        objects.set("projects/p1/ops/1.jsonl", "earlier");
        expect(await service.append(caller("pm"), "p1", "mine")).toBe(2);
        expect(objects.get("projects/p1/ops/1.jsonl")).toBe("earlier");
        expect(rows(MemoryLayer)[0].seq).toBe(2);
    });

    it("refuses a reader that doesn't write, and a layer without a key", async () => {
        await expect(service.append(caller("eng"), "p1", "x")).rejects.toThrow();
        await expect(service.append(caller("sec"), undefined, "x")).rejects.toThrow();
    });

    it("keeps the layers in the company's storage, beside the agents' folders", () => {
        expect([layerFolder(), layerFolder("p1")]).toEqual(["company", "projects/p1"]);
    });
});

describe("reading a layer", () => {
    beforeEach(async () => {
        await service.setKey(caller("pm"), "p1", envelope("k"));
        await service.append(caller("pm"), "p1", "a");
    });

    it("gives links up to the layer's number, to its readers only", async () => {
        expect(await service.downloadUrls(caller("eng"), "p1", ["ops/1.jsonl"])).toEqual([{ key: "ops/1.jsonl", url: "GET projects/p1/ops/1.jsonl" }]);
        await expect(service.downloadUrls(caller("eng"), "p1", ["ops/2.jsonl"])).rejects.toThrow();
        await expect(service.downloadUrls(caller("eng2"), "p1", ["ops/1.jsonl"])).rejects.toThrow();
        await expect(service.downloadUrls(caller("eng"), "p1", ["../sec/ops/1.jsonl"])).rejects.toThrow();
    });

    it("stops for an agent taken off the project", async () => {
        tables.set(Project, [{ id: "p1", tenantId: "t1", pmId: "pm", engineerIds: [] }]);
        await expect(service.downloadUrls(caller("eng"), "p1", ["ops/1.jsonl"])).rejects.toThrow();
    });
});

describe("snapshots", () => {
    beforeEach(async () => {
        await service.setKey(caller("pm"), "p1", envelope("k"));
        await service.append(caller("pm"), "p1", "a");
    });

    it("are written by the agent that keeps them, one version after another", async () => {
        expect((await service.snapshotUrl(caller("pm"), "p1", 1)).url).toBe("PUT projects/p1/snapshots/v1.json");
        await expect(service.snapshotUrl(caller("pm"), "p1", 2)).rejects.toThrow();
        await expect(service.snapshotUrl(caller("sec"), "p1", 1)).rejects.toThrow();
        await service.snapshotDone(caller("pm"), "p1", 1, 1);
        expect([rows(MemoryLayer)[0].snapshotVersion, rows(MemoryLayer)[0].snapshotSeq]).toEqual([1, 1]);
    });

    it("never hold more than the layer's ops, nor go back", async () => {
        await expect(service.snapshotDone(caller("pm"), "p1", 1, 5)).rejects.toThrow();
        await service.snapshotDone(caller("pm"), "p1", 2, 1);
        await expect(service.snapshotDone(caller("pm"), "p1", 1, 1)).rejects.toThrow();
    });
});

describe("the console's view of a layer", () => {
    it("links the latest snapshot and the ops after it, with the writers' keys", async () => {
        await service.setKey(caller("pm"), "p1", envelope("k"));
        for (const data of ["a", "b", "c"]) await service.append(caller("pm"), "p1", data);
        await service.snapshotDone(caller("pm"), "p1", 1, 2);
        const view = await service.forConsole(tenant, "p1");
        expect([view.seq, view.key, view.snapshot?.url, view.ops.map((op) => op.key), view.truncated]).toEqual([3, envelope("k"), "GET projects/p1/snapshots/v1.json", ["ops/3.jsonl"], false]);
        expect(view.keys.map((key) => key.id)).toEqual(["key-sec", "key-pm"]);
        expect((await service.forConsole(tenant)).ops).toEqual([]);
        await expect(service.forConsole(tenant, "other")).rejects.toThrow();
    });
});
