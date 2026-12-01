import { describe, expect, it, vi } from "vitest";

//-- migrations are bundled by webpack (import.meta.webpackContext); not needed for routing
vi.mock("../src/migrate", () => ({ runMigrations: async () => ({ message: "MIGRATION_SUCCESS" }) }));

import { handler } from "../src/app-entries/lambda.entry";

describe("lambda entry", () => {
    it("answers the WebSocket API in its own response shape (no cookies: API Gateway would turn it into a 502)", async () => {
        const response = await handler({ requestContext: { eventType: "CONNECT", routeKey: "$connect", connectionId: "c1" }, queryStringParameters: {} });
        expect(response).toHaveProperty("statusCode");
        expect(response).not.toHaveProperty("cookies");
    });
});
