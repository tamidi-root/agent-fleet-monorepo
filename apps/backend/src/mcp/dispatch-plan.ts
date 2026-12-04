import type { McpToolSpec } from "./tool-spec";

//-- How a tool call becomes an HTTP request against this same backend, and how the response becomes a tool result.
//-- The call goes back through the request handler on purpose: the agent session is checked again and the endpoint's
//-- DTO validation and access rules run, so a tool can do nothing the agent's own REST call couldn't.

//-- @clairejs/client's stringifyQueries: every value JSON-encoded, which HttpRequest.getQuery() undoes
const stringifyQueries = (queries: Record<string, unknown>): string =>
    Object.keys(queries)
        .filter((key) => queries[key] !== undefined)
        .map((key) => `${encodeURIComponent(key)}=${encodeURIComponent(JSON.stringify(queries[key]))}`)
        .join("&");

//-- structurally the framework's HttpData, which its index doesn't export
export interface DispatchHttpData {
    method: string;
    fullPath: string;
    headers: Record<string, string>;
    body: Record<string, unknown>;
    cookies: Record<string, string>;
}

export interface ToolCallResult {
    //-- the SDK's CallToolResult is open (extra keys allowed)
    [key: string]: unknown;
    content: { type: "text"; text: string }[];
    structuredContent?: Record<string, unknown>;
    isError?: boolean;
}

//-- `headers`: the caller's own that go with the call (the work's project)
export const planToolRequest = (spec: McpToolSpec, args: Record<string, unknown>, authorization: string, headers: Record<string, string> = {}): DispatchHttpData => {
    const params: Record<string, unknown> = {};
    const query: Record<string, unknown> = {};
    const body: Record<string, unknown> = {};
    for (const [name, source] of Object.entries(spec.fieldSources)) {
        if (args[name] === undefined) continue;
        (source === "params" ? params : source === "query" ? query : body)[name] = args[name];
    }
    let path = spec.endpoint.mount.replace(/:([A-Za-z0-9_]+)/g, (match, name: string) => (params[name] === undefined ? match : encodeURIComponent(String(params[name]))));
    const queryString = stringifyQueries(query);
    if (queryString) path = `${path}?${queryString}`;
    return { method: spec.endpoint.method, fullPath: path, headers: { ...headers, authorization, "content-type": "application/json" }, body, cookies: {} };
};

export const toToolResult = (response: { code?: number; value?: unknown }): ToolCallResult => {
    const code = response.code ?? 200;
    if (code >= 400) {
        const failure = (response.value ?? {}) as { name?: string; message?: string };
        return { isError: true, content: [{ type: "text", text: [failure.name, failure.message].filter(Boolean).join(": ") || `HTTP ${code}` }] };
    }
    const text = JSON.stringify(response.value ?? null);
    const isObject = typeof response.value === "object" && response.value !== null && !Array.isArray(response.value);
    return isObject ? { content: [{ type: "text", text }], structuredContent: response.value as Record<string, unknown> } : { content: [{ type: "text", text }] };
};
