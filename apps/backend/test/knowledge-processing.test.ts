import type { AbstractDbAdapter } from "@clairejs/orm";
import { beforeEach, describe, expect, it } from "vitest";

import {
    Agent,
    AgentStatus,
    Computer,
    type Envelope,
    KnowledgeFailure,
    KnowledgeFileGroup,
    KnowledgeItem,
    KnowledgeKind,
    KnowledgeState,
    Project,
    Role,
    type SystemSetting,
    type Tenant,
} from "common";

import type { AgentCaller } from "../src/services/agent-loop-service";
import type { AgentKeyService } from "../src/services/agent-key-service";
import { CLAIM_MS, KnowledgeService, PM_FIRST_MS, WORKING_MS } from "../src/services/knowledge-service";
import type { MemoryLayerService } from "../src/services/memory-layer-service";
import type { MemoryStorageService } from "../src/services/memory-storage-service";
import type { RealtimeEventService } from "../src/services/realtime/realtime-event-service";
import type { SystemSettingService } from "../src/services/system-setting-service";

type Row = Record<string, unknown> & { id: string };
type Condition = Record<string, unknown>;

//-- just enough of the ORM: _and / _or / _eq (undefined: the field is missing) / _in / _lt
const matches = (row: Row, condition: Condition): boolean =>
    Object.entries(condition).every(([op, value]) => {
        if (op === "_and") return (value as Condition[]).every((part) => matches(row, part));
        if (op === "_or") return (value as Condition[]).some((part) => matches(row, part));
        return Object.entries(value as Record<string, unknown>).every(([field, expected]) => {
            if (op === "_eq") return row[field] === expected;
            if (op === "_in") return (expected as unknown[]).includes(row[field]);
            if (op === "_lt") return row[field] !== undefined && Number(row[field]) < Number(expected);
            return false;
        });
    });

//-- null clears a field, as the ORM does
const assign = (row: Row, update: Record<string, unknown>) => {
    for (const [field, value] of Object.entries(update)) {
        if (value === null) delete row[field];
        else row[field] = value;
    }
};

const fakeDb = (tables: Map<unknown, Row[]>) => {
    let next = 0;
    const repo = (model: unknown) => {
        if (!tables.has(model)) tables.set(model, []);
        const rows = tables.get(model)!;
        return {
            getById: async (id: string) => rows.find((row) => row.id === id),
            getByIds: async (ids: string[]) => rows.filter((row) => ids.includes(row.id)),
            getOne: async (condition: Condition) => rows.find((row) => matches(row, condition)),
            getRecords: async (condition: Condition) => rows.filter((row) => matches(row, condition)),
            createOne: async (values: Record<string, unknown>) => {
                const row = { id: `row-${++next}`, createdAt: Date.now(), ...values };
                rows.push(row);
                return row;
            },
            updateById: async (id: string, update: Record<string, unknown>) => {
                const row = rows.find((other) => other.id === id);
                if (row) assign(row, update);
            },
            updateOne: async (condition: Condition, update: Record<string, unknown>) => {
                const row = rows.find((other) => matches(other, condition));
                if (row) assign(row, update);
                return row && { id: row.id };
            },
            deleteById: async (id: string) => {
                const at = rows.findIndex((row) => row.id === id);
                if (at >= 0) rows.splice(at, 1);
            },
            deleteMany: async (condition: Condition) => {
                for (let at = rows.length - 1; at >= 0; at--) if (matches(rows[at], condition)) rows.splice(at, 1);
            },
        };
    };
    return { use: repo } as unknown as AbstractDbAdapter;
};

const tenant = { id: "t1" } as Tenant;
const content = { v: 1 } as unknown as Envelope;
const agent = (id: string, role: Role, computerId?: string) => ({ id, name: id, role, tenantId: "t1", status: AgentStatus.AVAILABLE, ...(computerId && { computerId }) }) as unknown as Row;
const caller = (id: string) => ({ agent: rows(Agent).find((row) => row.id === id), tenant }) as unknown as AgentCaller;

let tables: Map<unknown, Row[]>;
let appended: [string, string | undefined, string][];
let settings: Partial<SystemSetting>;
let service: KnowledgeService;
const rows = (model: unknown) => tables.get(model) ?? [];
const item = (id: string) => rows(KnowledgeItem).find((row) => row.id === id) as unknown as KnowledgeItem;
const seen = (computerId: string, ago: number) => (rows(Computer).find((row) => row.id === computerId)!.lastSeenAt = Date.now() - ago);

beforeEach(() => {
    tables = new Map();
    appended = [];
    settings = {};
    tables.set(Agent, [agent("sec", Role.SECRETARY, "c-sec"), agent("pm", Role.PROJECT_MANAGER, "c-pm"), agent("eng", Role.ENGINEER, "c-eng")]);
    tables.set(Computer, ["c-sec", "c-pm", "c-eng"].map((id) => ({ id, tenantId: "t1", lastSeenAt: Date.now() })));
    tables.set(Project, [{ id: "p1", tenantId: "t1", name: "Billing", pmId: "pm", engineerIds: ["eng"] }]);
    const layers = {
        target: async () => ({ bucket: "b" }),
        append: async (who: AgentCaller, projectId: string | undefined, data: string) => (appended.push([who.agent.id, projectId, data]), appended.length),
    } as unknown as MemoryLayerService;
    const storage = { presign: async (_: unknown, folder: string, method: string, key: string, size?: number) => ({ url: `${method} ${folder}/${key}${size ? ` ${size}` : ""}`, expiresAt: 1 }) } as unknown as MemoryStorageService;
    const realtime = { publish: async () => undefined } as unknown as RealtimeEventService;
    const keys = { writersOf: async () => [] } as unknown as AgentKeyService;
    const system = { getSettings: async () => settings } as unknown as SystemSettingService;
    service = new KnowledgeService(fakeDb(tables), keys, realtime, layers, storage, system);
});

const add = async (projectId?: string) => (await service.save("t1", "owner", { kind: KnowledgeKind.REFERENCE, content, ...(projectId && { projectId }) })).id;
const due = async (who: string) => (await service.forAgent("t1", { id: who, role: (rows(Agent).find((row) => row.id === who) as unknown as Agent).role })).items.filter((entry) => entry.process).map((entry) => entry.id);

describe("who processes an item", () => {
    it("is a secretary for the company's, the project's PM for a project's", async () => {
        const company = await add();
        const project = await add("p1");
        expect(await due("sec")).toEqual([company]);
        expect(await due("pm")).toEqual([project]);
        expect(await due("eng")).toEqual([]);
    });

    it("falls back to the secretary when the PM's computer isn't working, or the item waited for it", async () => {
        const project = await add("p1");
        seen("c-pm", WORKING_MS + 1000);
        expect(await due("sec")).toContain(project);
        seen("c-pm", 0);
        expect(await due("sec")).not.toContain(project);
        item(project).pendingSince = Date.now() - PM_FIRST_MS - 1000;
        expect(await due("sec")).toContain(project);
    });

    it("shows an item no one can process as waiting", async () => {
        const company = await add();
        seen("c-sec", WORKING_MS + 1000);
        const { company: listed } = await service.list("t1");
        expect(listed.find((entry) => entry.id === company)?.processing.state).toBe(KnowledgeState.WAITING);
        expect(await due("sec")).toEqual([]);
    });
});

describe("processing an item", () => {
    it("claims one version once, renews it and commits one batch to the item's layer", async () => {
        const id = await add("p1");
        const claim = await service.claim(caller("pm"), id, 1);
        expect(claim.textUrl).toBe(`PUT knowledge/${id}/v1.txt`);
        await expect(service.claim(caller("sec"), id, 1)).rejects.toThrow();
        expect(await due("pm")).toEqual([]);
        await service.renew(caller("pm"), id, 1);
        expect(await service.commit(caller("pm"), id, 1, "batch")).toEqual({ seq: 1 });
        expect(appended).toEqual([["pm", "p1", "batch"]]);
        expect([item(id).state, item(id).processedBy, item(id).processedVersion, item(id).processedLayer, item(id).claimedBy]).toEqual([KnowledgeState.PROCESSED, "pm", 1, "p1", undefined]);
    });

    it("can't commit once the item changed: it is pending again under a new version", async () => {
        const id = await add();
        await service.claim(caller("sec"), id, 1);
        await service.save("t1", "owner", { kind: KnowledgeKind.REFERENCE, content }, id);
        await expect(service.commit(caller("sec"), id, 1, "batch")).rejects.toThrow();
        expect(appended).toEqual([]);
        expect([item(id).version, item(id).state]).toEqual([2, KnowledgeState.PENDING]);
        await expect(service.claim(caller("sec"), id, 1)).rejects.toThrow();
        await service.claim(caller("sec"), id, 2);
    });

    it("is taken over when a claim ends without a renewal", async () => {
        const id = await add("p1");
        await service.claim(caller("pm"), id, 1);
        item(id).claimedUntil = Date.now() - 1;
        item(id).pendingSince = Date.now() - PM_FIRST_MS - 1000;
        await service.claim(caller("sec"), id, 1);
        await expect(service.commit(caller("pm"), id, 1, "late")).rejects.toThrow();
        await service.commit(caller("sec"), id, 1, "batch");
        expect(appended.map(([who]) => who)).toEqual(["sec"]);
    });

    it("fails with a reason; one that may pass is tried again later, three invalid results stop", async () => {
        const id = await add();
        await service.claim(caller("sec"), id, 1);
        await service.fail(caller("sec"), id, 1, KnowledgeFailure.TOO_LARGE, "KNOWLEDGE_XLSX_MAX_ROWS");
        expect([item(id).state, item(id).failure, item(id).failureLimit, item(id).retryAt]).toEqual([KnowledgeState.FAILED, KnowledgeFailure.TOO_LARGE, "KNOWLEDGE_XLSX_MAX_ROWS", undefined]);
        expect(await due("sec")).toEqual([]);
        await service.reprocess("t1", id);
        for (let attempt = 1; attempt <= 3; attempt++) {
            await service.claim(caller("sec"), id, 2);
            await service.fail(caller("sec"), id, 2, KnowledgeFailure.INVALID_RESULT);
            if (attempt < 3) {
                expect(item(id).retryAt).toBeGreaterThan(Date.now());
                item(id).retryAt = Date.now() - 1;
            }
        }
        expect([item(id).failures, item(id).retryAt]).toEqual([3, undefined]);
    });

    it("gives the kept text of the version processed last to its readers only", async () => {
        const id = await add("p1");
        await expect(service.textUrl(caller("eng"), id)).rejects.toThrow();
        await service.claim(caller("pm"), id, 1);
        await service.commit(caller("pm"), id, 1, "batch");
        expect((await service.textUrl(caller("eng"), id)).url).toBe(`GET knowledge/${id}/v1.txt`);
        rows(Project)[0].engineerIds = [];
        await expect(service.textUrl(caller("eng"), id)).rejects.toThrow();
    });
});

describe("removing an item", () => {
    it("deletes one never processed at once", async () => {
        const id = await add();
        await service.remove("t1", id);
        expect(rows(KnowledgeItem)).toHaveLength(0);
    });

    it("keeps a processed one until an agent retires its entries", async () => {
        const id = await add();
        await service.claim(caller("sec"), id, 1);
        await service.commit(caller("sec"), id, 1, "batch");
        await service.remove("t1", id);
        expect((await service.list("t1")).company).toEqual([]);
        expect(await due("sec")).toEqual([id]);
        await service.claim(caller("sec"), id, 2);
        expect(item(id).state).toBe(KnowledgeState.REMOVING);
        await service.commit(caller("sec"), id, 2, "retire");
        expect(rows(KnowledgeItem)).toHaveLength(0);
    });
});

describe("knowledge files", () => {
    it("get an upload link only within their type's limit, which the platform admin sets", async () => {
        const upload = await service.fileUpload(tenant, { group: KnowledgeFileGroup.PDF, size: 1000 });
        expect(upload.objectKey).toMatch(/^files\/[A-Za-z0-9_-]{24}$/);
        expect(upload.url).toBe(`PUT knowledge/${upload.objectKey} 1000`);
        await expect(service.fileUpload(tenant, { group: KnowledgeFileGroup.TEXT, size: 3 * 1024 * 1024 + 17 })).rejects.toThrow();
        settings.KNOWLEDGE_TEXT_MAX_BYTES = 10 * 1024 * 1024;
        await service.fileUpload(tenant, { group: KnowledgeFileGroup.TEXT, size: 3 * 1024 * 1024 + 17 });
        expect((await service.list("t1")).limits.KNOWLEDGE_TEXT_MAX_BYTES).toBe(10 * 1024 * 1024);
    });

    it("are saved with the item, and a claim links to the file", async () => {
        const file = { objectKey: "files/abcdefghijklmnopqrstuvwx", group: KnowledgeFileGroup.XLSX, size: 2000 };
        const id = (await service.save("t1", "owner", { kind: KnowledgeKind.REFERENCE, content, file })).id;
        expect((await service.list("t1")).company[0].file).toEqual(file);
        expect((await service.claim(caller("sec"), id, 1)).fileUrl).toBe("GET knowledge/files/abcdefghijklmnopqrstuvwx");
        await expect(service.save("t1", "owner", { kind: KnowledgeKind.REFERENCE, content, file: { ...file, objectKey: "../other" } })).rejects.toThrow();
    });
});

describe("an item from before processing", () => {
    it("is pending at version 1, and processed like any other", async () => {
        if (!tables.has(KnowledgeItem)) tables.set(KnowledgeItem, []);
        rows(KnowledgeItem).push({ id: "old", tenantId: "t1", kind: KnowledgeKind.GUIDELINE, content: content as unknown as Row, createdAt: 1 });
        expect(await due("sec")).toEqual(["old"]);
        await service.claim(caller("sec"), "old", 1);
        await service.commit(caller("sec"), "old", 1, "batch");
        expect([item("old").version, item("old").state]).toEqual([1, KnowledgeState.PROCESSED]);
        expect(CLAIM_MS).toBeGreaterThan(0);
    });
});
