import type { APIGatewayProxyEventV2, APIGatewayProxyResultV2 } from "aws-lambda";

import { env } from "../config/config";
import { json, notImplemented } from "./http";

//-- HTTP API on api.<domain>: console + platform admin routes, and provider webhooks under /hooks/*.
export async function handleHttp(event: APIGatewayProxyEventV2): Promise<APIGatewayProxyResultV2> {
    const { method, path } = event.requestContext.http;

    if (method === "GET" && path === "/health") {
        return json(200, { service: "api", env, status: "ok" });
    }

    if (path.startsWith("/hooks/")) {
        return handleWebhook(method, path);
    }

    return notImplemented();
}

//-- Provider webhooks (slack, github, mail, ...): verify, normalize to `NormalizedEvent`, deliver to the agent.
function handleWebhook(method: string, path: string): APIGatewayProxyResultV2 {
    if (method === "GET" && path === "/hooks/health") {
        return json(200, { service: "hooks", status: "ok" });
    }
    return notImplemented();
}
