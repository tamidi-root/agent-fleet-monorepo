import { HttpMethod } from "@clairejs/core";
import { DefaultHttpRequestHandler, HttpResponse } from "@clairejs/server";
import { afterEach, describe, expect, it, vi } from "vitest";

import { HttpRequestHandler } from "../src/controllers/http-request-handler";

type HttpData = Parameters<DefaultHttpRequestHandler["handle"]>[0];

const request = (method: HttpMethod, fullPath: string) => ({ method, fullPath }) as HttpData;

//-- the framework's own handling is stubbed: what it answered goes through ours
const answered = (code: unknown, value: unknown = {}) => {
    const response = new HttpResponse();
    Object.assign(response, { code, value, headers: {}, cookies: {} });
    vi.spyOn(DefaultHttpRequestHandler.prototype, "handle").mockResolvedValue(response);
    return Object.create(HttpRequestHandler.prototype) as HttpRequestHandler;
};

describe("http request handler", () => {
    afterEach(() => vi.restoreAllMocks());

    it("answers a system error (a string code, as from an unreachable store) with 500", async () => {
        vi.spyOn(console, "error").mockImplementation(() => undefined);
        const handler = answered("ECONNREFUSED", { name: "Error", message: "connect ECONNREFUSED 127.0.0.1:8333" });
        const response = await handler.handle(request(HttpMethod.GET, "/agent-runtime/memory/manifest"));
        expect(response.code).toBe(500);
        expect(response.headers["Cache-Control"]).toBe("no-store");
        expect(console.error).toHaveBeenCalled();
    });

    it("keeps an HTTP status the request failed with", async () => {
        const response = await answered(404).handle(request(HttpMethod.GET, "/agents/x"));
        expect(response.code).toBe(404);
        expect(response.headers["Cache-Control"]).toBe("no-store");
    });

    it("lets a successful GET be reused briefly", async () => {
        const response = await answered(200).handle(request(HttpMethod.GET, "/agents"));
        expect(response.code).toBe(200);
        expect(response.headers["Cache-Control"]).toBe("private, max-age=15");
    });
});
