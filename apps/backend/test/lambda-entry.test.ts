import { describe, expect, it, vi } from "vitest";

//-- migrations are bundled by webpack (import.meta.webpackContext); not needed for routing
vi.mock("../src/migrate", () => ({ runMigrations: async () => ({ message: "MIGRATION_SUCCESS" }) }));

import { handler } from "../src/app-entries/lambda.entry";

describe("lambda entry", () => {
    it("accepts websocket connects", async () => {
        expect(await handler({ requestContext: { eventType: "CONNECT", routeKey: "$connect" } })).toEqual({ statusCode: 200 });
    });

    it("runs scheduled jobs", async () => {
        expect(await handler({ job: "sweeper" })).toEqual({ job: "sweeper", status: "noop" });
        expect(await handler({ job: "billing" })).toEqual({ job: "billing", status: "noop" });
    });
});
