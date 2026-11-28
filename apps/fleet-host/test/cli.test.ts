import { describe, expect, it } from "vitest";

import { parseArgs } from "../src/cli";

describe("fleet-host cli", () => {
    it("parses register with a token", () => {
        expect(parseArgs(["register", "--token", "abc", "--api", "http://localhost:4000"])).toEqual({
            name: "register",
            token: "abc",
            api: "http://localhost:4000",
        });
    });

    it("refuses register without a token", () => {
        expect(() => parseArgs(["register"])).toThrow("--token");
    });

    it("falls back to help", () => {
        expect(parseArgs([])).toEqual({ name: "help" });
    });
});
