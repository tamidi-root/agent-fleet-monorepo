import type { AbstractDbAdapter, ITransaction } from "@clairejs/orm";
import { beforeEach, describe, expect, it } from "vitest";

import { AgentChannel, Attention, AttentionState, KnowledgeItem, Project, ProjectConnector, Task } from "common";

import { ProjectService } from "../src/services/project-service";
import type { UploadService } from "../src/services/upload-service";

type Row = Record<string, unknown> & { id: string };
type Condition = Record<string, unknown>;

//-- just enough of the ORM: _and / _eq
const matches = (row: Row, condition: Condition): boolean =>
    Object.entries(condition).every(([op, value]) => {
        if (op === "_and") return (value as Condition[]).every((part) => matches(row, part));
        return Object.entries(value as Record<string, unknown>).every(([field, expected]) => op === "_eq" && row[field] === expected);
    });

const fakeDb = (tables: Map<unknown, Row[]>) => {
    const repo = (model: unknown) => {
        if (!tables.has(model)) tables.set(model, []);
        const rows = () => tables.get(model)!;
        const keep = (drop: (row: Row) => boolean) => tables.set(model, rows().filter((row) => !drop(row)));
        return {
            getById: async (id: string) => rows().find((row) => row.id === id),
            getRecords: async (condition: Condition) => rows().filter((row) => matches(row, condition)),
            count: async (condition: Condition) => rows().filter((row) => matches(row, condition)).length,
            updateById: async (id: string, update: Record<string, unknown>) => {
                const row = rows().find((other) => other.id === id);
                if (row) Object.assign(row, update);
            },
            updateMany: async (condition: Condition, update: Record<string, unknown>) => {
                for (const row of rows().filter((other) => matches(other, condition))) Object.assign(row, update);
            },
            deleteById: async (id: string) => keep((row) => row.id === id),
            deleteMany: async (condition: Condition) => keep((row) => matches(row, condition)),
        };
    };
    return { use: repo } as unknown as AbstractDbAdapter;
};

const tx = {} as ITransaction;

describe("deleting a project", () => {
    let tables: Map<unknown, Row[]>;
    let service: ProjectService;

    beforeEach(() => {
        tables = new Map<unknown, Row[]>([
            [Project, [{ id: "p1", tenantId: "t1", name: "Shop" }, { id: "p2", tenantId: "t1", name: "Blog" }]],
            [ProjectConnector, [{ id: "pc1", projectId: "p1" }, { id: "pc2", projectId: "p2" }]],
            [KnowledgeItem, [{ id: "k1", tenantId: "t1", projectId: "p1" }, { id: "k2", tenantId: "t1" }]],
            [Attention, [{ id: "a1", tenantId: "t1", projectId: "p1", state: AttentionState.OPEN }, { id: "a2", tenantId: "t1", projectId: "p2", state: AttentionState.OPEN }]],
            [AgentChannel, [{ id: "c1", tenantId: "t1", projectIds: ["p1", "p2"] }, { id: "c2", tenantId: "t1" }]],
            [Task, []],
        ]);
        service = new ProjectService(fakeDb(tables), {} as UploadService);
    });

    it("takes its connectors, knowledge and open asks with it, and leaves the rest", async () => {
        await service.remove("t1", "p1", tx);

        expect(tables.get(Project)!.map((row) => row.id)).toEqual(["p2"]);
        expect(tables.get(ProjectConnector)!.map((row) => row.id)).toEqual(["pc2"]);
        expect(tables.get(KnowledgeItem)!.map((row) => row.id)).toEqual(["k2"]);
        expect(tables.get(Attention)!.map((row) => row.state)).toEqual([AttentionState.DISMISSED, AttentionState.OPEN]);
        expect(tables.get(AgentChannel)![0].projectIds).toEqual(["p2"]);
    });

    it("refuses a project with tasks", async () => {
        tables.get(Task)!.push({ id: "task1", tenantId: "t1", projectId: "p1" });
        await expect(service.remove("t1", "p1", tx)).rejects.toThrow();
        expect(tables.get(Project)!.length).toBe(2);
    });

    it("refuses another company's project", async () => {
        await expect(service.remove("t2", "p1", tx)).rejects.toThrow();
        expect(tables.get(Project)!.length).toBe(2);
    });
});
