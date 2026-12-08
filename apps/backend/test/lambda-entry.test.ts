import { describe, expect, it, vi } from "vitest";

//-- migrations are bundled by webpack (import.meta.webpackContext); not needed for routing
vi.mock("../src/migrate", () => ({ runMigrations: async () => ({ message: "MIGRATION_SUCCESS" }) }));

import { shapeResponse } from "../src/app-entries/lambda.entry";

const connect = { requestContext: { eventType: "CONNECT", routeKey: "$connect", connectionId: "c1" }, queryStringParameters: {} };
const answered = { statusCode: 200, body: "{}", headers: { "Content-Type": "application/json" }, cookies: ["a=b"] };

//-- the rule alone: no server is started (it would need the database)
describe("lambda entry", () => {
    it("answers the WebSocket API in its own response shape (no cookies: API Gateway would turn it into a 502)", () => {
        const response = shapeResponse(connect, answered);
        expect(response).toEqual({ statusCode: 200, body: "{}", headers: { "Content-Type": "application/json" } });
        expect(response).not.toHaveProperty("cookies");
    });

    it("leaves an HTTP API response as it is, cookies included", () => {
        const http = { version: "2.0", rawPath: "/health", requestContext: { http: { method: "GET" } } };
        expect(shapeResponse(http, answered)).toBe(answered);
    });

    it("a socket response without cookies is passed through", () => {
        const plain = { statusCode: 200, body: "" };
        expect(shapeResponse(connect, plain)).toBe(plain);
    });
});
