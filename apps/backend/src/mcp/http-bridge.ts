//-- The MCP SDK's web-standard transport speaks fetch Request and Response.
//-- ClaireJS hands a controller its own HttpRequest and expects an
//-- HttpResponse back, and never exposes the Node socket. These two functions
//-- are the whole adapter between them; nothing here streams, which is fine
//-- because the transport runs in JSON mode.

export interface BridgeRequestInput {
    url: string;
    method: string;
    headers: Record<string, string>;
    body?: unknown;
}

export interface BridgeResponse {
    status: number;
    headers: Record<string, string>;
    value: unknown;
}

//-- Headers the transport must not see again: the body is re-serialised on
//-- the way in and re-encoded by the framework on the way out.
const DROPPED_RESPONSE_HEADERS = new Set([
    "content-length",
    "transfer-encoding",
]);

export const toFetchRequest = (input: BridgeRequestInput): Request => {
    const headers = new Headers();

    for (const [name, value] of Object.entries(input.headers)) {
        if (typeof value === "string") {
            headers.set(name, value);
        }
    }

    const hasBody =
        input.body !== undefined && input.method.toLowerCase() !== "get";
    if (hasBody) {
        headers.set("content-type", "application/json");
    }

    return new Request(input.url, {
        method: input.method.toUpperCase(),
        headers,
        body: hasBody ? JSON.stringify(input.body) : undefined,
    });
};

export const fromFetchResponse = async (
    response: Response
): Promise<BridgeResponse> => {
    const headers: Record<string, string> = {};
    response.headers.forEach((value, name) => {
        if (!DROPPED_RESPONSE_HEADERS.has(name.toLowerCase())) {
            headers[name.toLowerCase()] = value;
        }
    });

    const text = await response.text();
    const isJson = (headers["content-type"] ?? "").includes(
        "application/json"
    );

    let value: unknown = text.length ? text : undefined;
    if (isJson && text.length) {
        try {
            value = JSON.parse(text);
        } catch {
            //-- Leave the raw text; the framework will send it as a string.
        }
    }

    return { status: response.status, headers, value };
};
