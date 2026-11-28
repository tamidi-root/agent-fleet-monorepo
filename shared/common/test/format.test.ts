import { describe, expect, it } from "vitest";

import { DOMAIN_PATTERN, formatCents, normalizeDomain, percentOf, slugify } from "../src";

describe("format helpers", () => {
    it("formats cents as exact dollars", () => {
        expect(formatCents(4210)).toBe("$42.10");
        expect(formatCents(undefined)).toBe("$0.00");
    });

    it("caps percentages and handles an empty whole", () => {
        expect(percentOf(82, 100)).toBe(82);
        expect(percentOf(150, 100)).toBe(100);
        expect(percentOf(5, 0)).toBe(0);
    });

    it("slugifies names, including Vietnamese", () => {
        expect(slugify("Your Company")).toBe("your-company");
        expect(slugify("Công ty Đông Á")).toBe("cong-ty-dong-a");
    });

    it("validates mail domains", () => {
        expect(DOMAIN_PATTERN.test(normalizeDomain(" Agents.YourCompany.com. "))).toBe(true);
        expect(DOMAIN_PATTERN.test("not a domain")).toBe(false);
    });
});
