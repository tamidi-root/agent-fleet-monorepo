import { HttpMethod, Register } from "@clairejs/core";
import { DefaultHttpRequestHandler } from "@clairejs/server";

type HttpData = Parameters<DefaultHttpRequestHandler["handle"]>[0];

import "./security/authorizer-provider";

import "./system-controller";
import "./session-controller";
import "./user-controller";
import "./tenant-controller";
import "./upload-controller";
import "./payment-callback-controller";

//-- console, company-scoped
import "./agent-controller";
import "./project-controller";
import "./company-settings-controller";
import "./activity-controller";

//-- platform admin
import "./admin/admin-session-controller";
import "./admin/admin-controller";
import "./admin/admin-billing-controller";

//-- How long the browser apps may reuse a GET response (their http client caches it in memory per session and
//-- company, and drops everything after any write). Live views opt out.
const GET_MAX_AGE_SECONDS = 15;
//-- company settings: the registration token is shown once, and computers are polled live
const NO_STORE_PATHS = [/^\/company-settings/, /^\/health$/, /^\/hooks\//, /^\/billing\//, /^\/callback\//];

@Register()
export class HttpRequestHandler extends DefaultHttpRequestHandler {
    async handle(httpData: HttpData) {
        const response = await super.handle(httpData);
        const ok = !response.code || response.code < 300;
        const path = httpData.fullPath.split("?")[0];

        response.headers["Cache-Control"] =
            httpData.method === HttpMethod.GET && ok && !NO_STORE_PATHS.some((pattern) => pattern.test(path))
                ? `private, max-age=${GET_MAX_AGE_SECONDS}`
                : "no-store";

        return response;
    }
}
