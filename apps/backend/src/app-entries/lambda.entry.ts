import { lambdaRequestMapper, LambdaWrapper } from "@clairejs/server";

import { serverFactory } from "../app";
import { runMigrations } from "../migrate";
import { isJobEvent, runJob } from "../jobs";

//-- Pending migrations run once per cold start (there is no separate migrator Lambda); they are
//-- idempotent and recorded in the database.
let migrated: Promise<unknown> | undefined;

const lambdaHandler = new LambdaWrapper(async () => {
    migrated ??= runMigrations();
    await migrated;
    return await serverFactory();
}, lambdaRequestMapper).handler;

interface SocketEvent {
    requestContext: { eventType: string; routeKey: string };
}

const isSocketEvent = (event: unknown): event is SocketEvent =>
    typeof event === "object" && event !== null && "requestContext" in event &&
    typeof (event as SocketEvent).requestContext === "object" && "eventType" in (event as SocketEvent).requestContext;

//-- One function for everything, as in myshop-v2: HTTP API, WebSocket API and scheduled jobs.
export const handler = async (event: unknown) => {
    if (isJobEvent(event)) {
        return runJob(event);
    }

    if (isSocketEvent(event)) {
        //-- WebSocket API on wss.<domain>: laptops and fleet-host (relay, heartbeats, wake-ups). Not built yet.
        const { routeKey } = event.requestContext;
        return { statusCode: routeKey === "$connect" || routeKey === "$disconnect" ? 200 : 501 };
    }

    return await lambdaHandler(event);
};
