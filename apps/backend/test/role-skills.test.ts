import { describe, expect, it } from "vitest";

import { packOf, roleSkillsOf } from "../src/services/agent-service";

describe("roleSkillsOf", () => {
    it("keeps required skills once and only suggested packs that still exist", () => {
        const skills = roleSkillsOf({ requiredSkillIds: ["identity", "identity", "task-protocol"], suggestedPackIds: ["p1", "gone", "p1"] }, ["p1", "p2"]);

        expect(skills).toEqual({ required: ["identity", "task-protocol"], suggestedPackIds: ["p1"] });
    });

    it("is empty for a role nobody set up", () => {
        expect(roleSkillsOf(undefined, ["p1"])).toEqual({ required: [], suggestedPackIds: [] });
    });
});

describe("packOf", () => {
    it("sends a pack's skills once, and its description only when set", () => {
        expect(packOf({ id: "p1", name: "Web", skillIds: ["backend", "frontend", "backend"] } as never)).toEqual({ id: "p1", name: "Web", skillIds: ["backend", "frontend"] });
    });
});
