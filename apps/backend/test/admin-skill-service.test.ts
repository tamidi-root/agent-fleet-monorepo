import type { AbstractDbAdapter } from "@clairejs/orm";
import { describe, expect, it } from "vitest";

import { Agent, AgentStatus, Role, RoleDefault, Skill } from "common";

import { AdminSkillService } from "../src/services/admin-skill-service";

interface FakeAgent {
    id: string;
    role: Role;
    status: AgentStatus;
    skills?: string[];
}

type AgentQuery = { _and: [{ _eq: { role: Role } }, { _neq: { status: AgentStatus } }] } | { _neq: { status: AgentStatus } };

//-- just enough of the adapter for the service: role defaults, company skills, agents by role / not deleted, updates by id
const fakeDb = (agents: FakeAgent[], roleDefaults: Partial<RoleDefault>[] = [], companySkillIds: string[] = []) => {
    const updates: { id: string; skills: string[] }[] = [];
    const db = {
        use: (model: unknown) => {
            if (model === RoleDefault) {
                return { getRecords: async () => roleDefaults };
            }
            if (model === Skill) {
                return { getRecords: async () => companySkillIds.map((skillId) => ({ skillId })) };
            }
            if (model !== Agent) {
                throw new Error("unexpected model");
            }
            return {
                getRecords: async (query: AgentQuery) => {
                    const [role, status] = "_and" in query ? [query._and[0]._eq.role, query._and[1]._neq.status] : [undefined, query._neq.status];
                    return agents
                        .filter((agent) => (!role || agent.role === role) && agent.status !== status)
                        .map((agent) => ({ ...agent }));
                },
                updateById: async (id: string, update: { skills: string[] }) => {
                    updates.push({ id, skills: update.skills });
                },
            };
        },
    } as unknown as AbstractDbAdapter;
    return { db, updates };
};

const versions = new Map([
    ["git", 3],
    ["review", 2],
]);

describe("syncRoleSkills", () => {
    it("adds the role's missing skills, drops platform skills it no longer has, keeps company skills and pinned versions", async () => {
        const { db, updates } = fakeDb(
            [
                { id: "a1", role: Role.ENGINEER, status: AgentStatus.AVAILABLE, skills: ["backend@1", "git@1"] },
                { id: "a2", role: Role.ENGINEER, status: AgentStatus.AVAILABLE, skills: ["git@3", "review@2"] },
                { id: "a3", role: Role.ENGINEER, status: AgentStatus.NO_COMPUTER },
                { id: "a4", role: Role.ENGINEER, status: AgentStatus.DELETED, skills: [] },
                { id: "a5", role: Role.ENGINEER, status: AgentStatus.DEACTIVATED, skills: ["git@3", "acme-style@2"] },
                { id: "a6", role: Role.SECRETARY, status: AgentStatus.AVAILABLE, skills: [] },
            ],
            [],
            ["acme-style"],
        );

        const changed = await new AdminSkillService(db).syncRoleSkills(Role.ENGINEER, ["git", "review"], versions);

        expect(changed).toBe(3);
        expect(updates).toEqual([
            { id: "a1", skills: ["git@1", "review@2"] },
            { id: "a3", skills: ["git@3", "review@2"] },
            { id: "a5", skills: ["git@3", "acme-style@2", "review@2"] },
        ]);
    });

    it("an empty list leaves the role's agents with their company skills only", async () => {
        const { db, updates } = fakeDb([{ id: "a1", role: Role.ENGINEER, status: AgentStatus.AVAILABLE, skills: ["git@3", "acme-style@1"] }], [], ["acme-style"]);

        expect(await new AdminSkillService(db).syncRoleSkills(Role.ENGINEER, [], versions)).toBe(1);
        expect(updates).toEqual([{ id: "a1", skills: ["acme-style@1"] }]);
    });
});

describe("hotfixRequiredSkill", () => {
    const agents: FakeAgent[] = [
        //-- auto-update on or off makes no difference
        { id: "a1", role: Role.ENGINEER, status: AgentStatus.AVAILABLE, skills: ["backend@2", "git@1"] },
        { id: "a2", role: Role.ENGINEER, status: AgentStatus.DEACTIVATED, skills: ["git@3"] },
        //-- a role that doesn't require it still moves: the agent has the skill
        { id: "a3", role: Role.SECRETARY, status: AgentStatus.AVAILABLE, skills: ["git@2", "mail@1"] },
        { id: "a4", role: Role.ENGINEER, status: AgentStatus.DELETED, skills: ["git@1"] },
        { id: "a5", role: Role.ENGINEER, status: AgentStatus.AVAILABLE, skills: ["git@4"] },
        { id: "a6", role: Role.PROJECT_MANAGER, status: AgentStatus.AVAILABLE, skills: ["backend@1"] },
    ];

    it("moves every agent with a required skill to the published version", async () => {
        const { db, updates } = fakeDb(agents, [{ role: Role.ENGINEER, requiredSkillIds: ["git"] }]);

        expect(await new AdminSkillService(db).hotfixRequiredSkill("git", 4, undefined)).toBe(3);
        expect(updates).toEqual([
            { id: "a1", skills: ["backend@2", "git@4"] },
            { id: "a2", skills: ["git@4"] },
            { id: "a3", skills: ["git@4", "mail@1"] },
        ]);
    });

    it("leaves agents alone when no role requires the skill", async () => {
        const { db, updates } = fakeDb(agents, [{ role: Role.ENGINEER, requiredSkillIds: ["git"] }]);

        expect(await new AdminSkillService(db).hotfixRequiredSkill("backend", 3, undefined)).toBe(0);
        expect(updates).toEqual([]);
    });
});
