import { describe, expect, it } from "vitest";

import { roleSkillsOf } from "../src/services/agent-service";

describe("roleSkillsOf", () => {
    it("keeps a skill required or optional, and a pack's skills among the optional ones", () => {
        const skills = roleSkillsOf({
            requiredSkillIds: ["identity", "identity", "task-protocol"],
            optionalSkillIds: ["backend", "identity", "frontend", "research"],
            packs: [
                { id: "p1", name: "Web", description: "Screens and APIs", skillIds: ["backend", "frontend", "frontend", "identity", "gone"] },
                { id: "p2", name: "Empty", skillIds: [] },
            ],
        });

        expect(skills.required).toEqual(["identity", "task-protocol"]);
        expect(skills.optional).toEqual(["backend", "frontend", "research"]);
        expect(skills.packs).toEqual([
            { id: "p1", name: "Web", description: "Screens and APIs", skillIds: ["backend", "frontend"] },
            { id: "p2", name: "Empty", skillIds: [] },
        ]);
    });

    it("is empty for a role nobody set up", () => {
        expect(roleSkillsOf(undefined)).toEqual({ required: [], optional: [], packs: [] });
    });
});
