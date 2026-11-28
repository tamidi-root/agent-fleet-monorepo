import { describe, expect, it } from "vitest";

import { REQUIRED_SKILLS, Role } from "../src";

describe("roles", () => {
    it("has exactly the three fixed roles", () => {
        expect(Object.values(Role)).toEqual(["SECRETARY", "PROJECT_MANAGER", "ENGINEER"]);
    });

    it("defines required skills for every role", () => {
        for (const role of Object.values(Role)) {
            expect(REQUIRED_SKILLS[role].length).toBeGreaterThan(0);
        }
    });
});
