import { describe, expect, it } from "vitest";

import { fromFetchResponse, toFetchRequest } from "../../src/mcp/http-bridge";

describe("toFetchRequest", () => {
    it("builds a POST with the headers and a JSON body", async () => {
        const request = toFetchRequest({
            url: "http://localhost:8200/mcp",
            method: "post",
            headers: { authorization: "Bearer x", accept: "application/json, text/event-stream" },
            body: { jsonrpc: "2.0", id: 1, method: "ping" },
        });

        expect(request.method).toBe("POST");
        expect(request.url).toBe("http://localhost:8200/mcp");
        expect(request.headers.get("authorization")).toBe("Bearer x");
        expect(request.headers.get("content-type")).toBe("application/json");
        expect(await request.json()).toEqual({
            jsonrpc: "2.0",
            id: 1,
            method: "ping",
        });
    });

    it("skips headers that are not single strings", () => {
        const request = toFetchRequest({
            url: "http://localhost:8200/mcp",
            method: "get",
            headers: {
                "x-multi": ["a", "b"] as unknown as string,
                host: "localhost",
            },
        });

        expect(request.headers.get("x-multi")).toBeNull();
        expect(request.headers.get("host")).toBe("localhost");
    });

    it("drops body for GET requests", async () => {
        const request = toFetchRequest({
            url: "http://localhost:8200/mcp",
            method: "get",
            headers: {},
            body: { ignored: true },
        });

        expect(request.method).toBe("GET");
        expect(request.headers.get("content-type")).toBeNull();
        expect(await request.text()).toBe("");
    });
});

describe("fromFetchResponse", () => {
    it("parses a JSON body and keeps the content type", async () => {
        const response = new Response(JSON.stringify({ ok: true }), {
            status: 200,
            headers: {
                "content-type": "application/json",
                "content-length": "11",
            },
        });

        expect(await fromFetchResponse(response)).toEqual({
            status: 200,
            headers: { "content-type": "application/json" },
            value: { ok: true },
        });
    });

    it("returns undefined for an empty body and keeps text otherwise", async () => {
        expect(await fromFetchResponse(new Response(null, { status: 202 })))
            .toEqual({
                status: 202,
                headers: {},
                value: undefined,
            });
        const text = await fromFetchResponse(
            new Response("nope", {
                status: 406,
                headers: { "content-type": "text/plain" },
            })
        );
        expect(text.value).toBe("nope");
    });

    it("returns raw text when JSON is malformed", async () => {
        const response = new Response("{not json", {
            status: 200,
            headers: { "content-type": "application/json" },
        });

        expect(await fromFetchResponse(response)).toEqual({
            status: 200,
            headers: { "content-type": "application/json" },
            value: "{not json",
        });
    });
});
