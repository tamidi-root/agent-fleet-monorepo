import type { AbstractDbAdapter } from "@clairejs/orm";
import { describe, expect, it } from "vitest";

import { Agent, AgentStatus, Project, ProjectSecret, Role } from "common";

import { ProjectSecretService, readsSecret } from "../src/services/project-secret-service";

type Row = Record<string, unknown> & { id: string };
type Condition = Record<string, unknown>;

//-- just enough of the ORM: _and / _eq / _in
const matches = (row: Row, condition: Condition): boolean =>
    Object.entries(condition).every(([op, value]) => {
        if (op === "_and") return (value as Condition[]).every((part) => matches(row, part));
        return Object.entries(value as Record<string, unknown>).every(([field, expected]) =>
            op === "_eq" ? row[field] === expected : op === "_in" ? (expected as unknown[]).includes(row[field]) : false,
        );
    });

const fakeDb = (tables: Map<unknown, Row[]>) =>
    ({
        use: (model: unknown) => {
            const rows = () => tables.get(model) || [];
            return {
                getById: async (id: string) => rows().find((row) => row.id === id),
                getOne: async (condition: Condition) => rows().find((row) => matches(row, condition)),
                getRecords: async (condition: Condition) => rows().filter((row) => matches(row, condition)),
                createOne: async (row: Record<string, unknown>) => {
                    const created = { id: `s${rows().length + 1}`, createdAt: 1, ...row };
                    tables.set(model, [...rows(), created]);
                    return created;
                },
                updateById: async (id: string, update: Record<string, unknown>) => {
                    const row = rows().find((other) => other.id === id);
                    if (row) Object.assign(row, update);
                },
            };
        },
    }) as unknown as AbstractDbAdapter;

const envelope = (wraps: number) => ({ v: 1, nonce: `n${wraps}`, body: "b", by: "t", sig: "s", wraps: Array.from({ length: wraps }, (_, i) => ({ to: `k${i}`, enc: "e", key: "w" })) });

const project = { id: "p1", tenantId: "t1", name: "Prochain", pmId: "pm", engineerIds: ["e1", "e2"] };
const agents = [
    { id: "pm", tenantId: "t1", name: "Nathan", role: Role.PROJECT_MANAGER, status: AgentStatus.AVAILABLE },
    { id: "e1", tenantId: "t1", name: "Eve", role: Role.ENGINEER, status: AgentStatus.AVAILABLE },
    { id: "sec", tenantId: "t1", name: "Sara", role: Role.SECRETARY, status: AgentStatus.AVAILABLE },
    { id: "other", tenantId: "t1", name: "Olly", role: Role.ENGINEER, status: AgentStatus.AVAILABLE },
];

describe("who reads a project secret", () => {
    it("is the roles ticked on the project, and the secretary always", () => {
        const pmOnly = { roles: [Role.PROJECT_MANAGER] };
        expect(readsSecret(project, pmOnly, agents[0])).toBe(true);
        expect(readsSecret(project, pmOnly, agents[1])).toBe(false);
        expect(readsSecret(project, pmOnly, agents[2])).toBe(true);
        const engineers = { roles: [Role.ENGINEER] };
        expect(readsSecret(project, engineers, agents[0])).toBe(false);
        expect(readsSecret(project, engineers, agents[1])).toBe(true);
        //-- an engineer on another project, and a deleted secretary
        expect(readsSecret(project, engineers, agents[3])).toBe(false);
        expect(readsSecret(project, engineers, { ...agents[2], status: AgentStatus.DELETED })).toBe(false);
    });
});

describe("project secrets", () => {
    const setup = () => {
        const tables = new Map<unknown, Row[]>([
            [Project, [{ ...project }]],
            [Agent, agents.map((agent) => ({ ...agent }))],
            [ProjectSecret, []],
        ]);
        return { tables, service: new ProjectSecretService(fakeDb(tables)) };
    };

    it("are added with a valid name, a ticked role and a sealed value", async () => {
        const { service } = setup();
        await expect(service.set("t1", "p1", { name: "mongo-uri", roles: [Role.ENGINEER], value: envelope(1) }, "u1", {})).rejects.toThrow();
        await expect(service.set("t1", "p1", { name: "MONGO_URI", roles: [], value: envelope(1) }, "u1", {})).rejects.toThrow();
        await expect(service.set("t1", "p1", { name: "MONGO_URI", roles: [Role.SECRETARY], value: envelope(1) }, "u1", {})).rejects.toThrow();
        await expect(service.set("t1", "p1", { name: "MONGO_URI", roles: [Role.ENGINEER] }, "u1", {})).rejects.toThrow();
        const saved = await service.set("t1", "p1", { name: "MONGO_URI", note: " prod, read-only ", roles: [Role.ENGINEER], value: envelope(1) }, "u1", {});
        expect(saved).toMatchObject({ name: "MONGO_URI", note: "prod, read-only", roles: [Role.ENGINEER] });
        //-- the same name again: only the secretary's set replaces it
        await expect(service.set("t1", "p1", { name: "MONGO_URI", roles: [Role.ENGINEER], value: envelope(1) }, "u1", {})).rejects.toThrow();
        await service.set("t1", "p1", { name: "MONGO_URI", roles: [Role.PROJECT_MANAGER], value: envelope(2) }, "sec", { upsert: true });
        const [listed] = await service.list("t1", "p1");
        expect(listed).toMatchObject({ roles: [Role.PROJECT_MANAGER], updatedByAgent: "Sara" });
    });

    it("reach their readers with values, the secretary with every project's agents", async () => {
        const { service } = setup();
        await service.set("t1", "p1", { name: "PM_KEY", roles: [Role.PROJECT_MANAGER], value: envelope(1) }, "u1", {});
        await service.set("t1", "p1", { name: "DB_URI", roles: [Role.PROJECT_MANAGER, Role.ENGINEER], value: envelope(1) }, "u1", {});

        expect((await service.forAgent("t1", agents[0])).secrets.map((secret) => secret.name)).toEqual(["DB_URI", "PM_KEY"]);
        const engineer = await service.forAgent("t1", agents[1]);
        expect(engineer.secrets.map((secret) => secret.name)).toEqual(["DB_URI"]);
        expect(engineer.secrets[0].value).toBeDefined();
        expect(engineer.projects).toBeUndefined();
        expect((await service.forAgent("t1", agents[3])).secrets).toEqual([]);
        expect(await service.versionFor("t1", agents[3])).toBeUndefined();

        const secretary = await service.forAgent("t1", agents[2]);
        expect(secretary.secrets).toHaveLength(2);
        expect(secretary.projects).toEqual([{ id: "p1", name: "Prochain", pmId: "pm", engineerIds: ["e1", "e2"] }]);
    });

    it("change an agent's version when a value is widened to it", async () => {
        const { service, tables } = setup();
        const saved = await service.set("t1", "p1", { name: "DB_URI", roles: [Role.ENGINEER], value: envelope(1) }, "u1", {});
        const before = await service.versionFor("t1", agents[1]);
        Object.assign(tables.get(ProjectSecret)!.find((row) => row.id === saved.id)!, { value: { ...envelope(1), wraps: envelope(2).wraps } });
        expect(await service.versionFor("t1", agents[1])).not.toEqual(before);
    });
});
