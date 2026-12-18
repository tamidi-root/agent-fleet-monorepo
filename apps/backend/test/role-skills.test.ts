import { describe, expect, it } from "vitest";

import { pinnedSkills, roleSkillsOf } from "../src/services/agent-service";

describe("roleSkillsOf", () => {
    it("keeps the role's skills once", () => {
        expect(roleSkillsOf({ requiredSkillIds: ["identity", "identity", "task-protocol"] })).toEqual(["identity", "task-protocol"]);
    });

    it("is empty for a role nobody set up", () => {
        expect(roleSkillsOf(undefined)).toEqual([]);
    });
});

describe("pinnedSkills", () => {
    const catalog = [
        { skillId: "git", currentVersion: 3 },
        { skillId: "frontend", currentVersion: 2 },
        { skillId: "acme-style", currentVersion: 4, company: true },
    ];

    it("gives the role's platform skills and the chosen company skills, never a chosen platform skill", () => {
        expect(pinnedSkills(["git"], ["acme-style", "frontend"], catalog)).toEqual(["git@3", "acme-style@4"]);
    });

    it("keeps pinned versions, and drops what the role and the choice no longer have", () => {
        expect(pinnedSkills(["git"], [], catalog, ["git@1", "frontend@1", "acme-style@2"])).toEqual(["git@1"]);
    });
});
