import type { APIGatewayProxyEventV2, APIGatewayProxyStructuredResultV2 } from "aws-lambda";
import { describe, expect, it } from "vitest";

import { handler } from "../src/app-entries/lambda.entry";

const request = (method: string, path: string) =>
    ({ requestContext: { http: { method, path } } }) as unknown as APIGatewayProxyEventV2;

describe("lambda entry", () => {
    it("answers /health", async () => {
        const res = (await handler(request("GET", "/health"))) as APIGatewayProxyStructuredResultV2;
        expect(res.statusCode).toBe(200);
        expect(JSON.parse(res.body as string)).toMatchObject({ service: "api", status: "ok" });
    });

    it("routes /hooks/* to the webhook handler", async () => {
        const res = (await handler(request("GET", "/hooks/health"))) as APIGatewayProxyStructuredResultV2;
        expect(JSON.parse(res.body as string)).toMatchObject({ service: "hooks" });
    });

    it("returns 501 for routes not built yet", async () => {
        const res = (await handler(request("GET", "/agents"))) as APIGatewayProxyStructuredResultV2;
        expect(res.statusCode).toBe(501);
    });

    it("accepts websocket connects", async () => {
        const res = await handler({ requestContext: { eventType: "CONNECT", routeKey: "$connect" } });
        expect(res).toEqual({ statusCode: 200 });
    });

    it("runs scheduled jobs", async () => {
        expect(await handler({ job: "sweeper" })).toEqual({ job: "sweeper", status: "noop" });
        expect(await handler({ job: "billing" })).toEqual({ job: "billing", status: "noop" });
    });
});
