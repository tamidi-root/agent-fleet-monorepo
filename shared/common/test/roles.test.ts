import { describe, expect, it } from "vitest";

import { Role, SECRETARIES_PER_TENANT } from "../src";

describe("roles", () => {
    it("has exactly the three fixed roles", () => {
        expect(Object.values(Role)).toEqual(["SECRETARY", "PROJECT_MANAGER", "ENGINEER"]);
    });

    it("allows one secretary per tenant", () => {
        expect(SECRETARIES_PER_TENANT).toBe(1);
    });
});
