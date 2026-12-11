import { HttpMethod, Register } from "@clairejs/core";
import { DefaultHttpRequestHandler } from "@clairejs/server";

type HttpData = Parameters<DefaultHttpRequestHandler["handle"]>[0];

//-- How long the browser apps may reuse a GET response (their http client caches it in memory per session and
//-- company, and drops everything after any write). Live views opt out.
const GET_MAX_AGE_SECONDS = 15;
//-- company settings: computers are polled live, and Add computer returns its token once; fleet-host calls
const NO_STORE_PATHS = [/^\/company-settings/, /^\/host\//, /^\/agent-runtime\//, /^\/health$/, /^\/hooks\//, /^\/billing\//, /^\/callback\//];

const isHttpStatus = (code: unknown): code is number => typeof code === "number" && Number.isInteger(code) && code >= 100 && code <= 599;

@Register()
export class HttpRequestHandler extends DefaultHttpRequestHandler {
    async handle(httpData: HttpData) {
        const response = await super.handle(httpData);
        //-- the framework answers a failed request with the error's `code` as its status; a system error's code is a
        //-- string (ECONNREFUSED from an unreachable store), which no status is: that is the server's own failure
        if (!isHttpStatus(response.code)) {
            console.error(`${httpData.method}:${httpData.fullPath} failed with ${String(response.code)}`, response.value);
            response.code = 500;
        }
        const ok = (response.code ?? 200) < 300;
        const path = httpData.fullPath.split("?")[0];

        response.headers["Cache-Control"] =
            httpData.method === HttpMethod.GET && ok && !NO_STORE_PATHS.some((pattern) => pattern.test(path))
                ? `private, max-age=${GET_MAX_AGE_SECONDS}`
                : "no-store";

        return response;
    }
}
