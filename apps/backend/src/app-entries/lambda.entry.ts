import { lambdaRequestMapper, LambdaWrapper } from "@clairejs/server";

import { serverFactory } from "../app";
import { isJobEvent, runJob } from "../jobs";

//-- Migrations are not run here: the deploy runs the migrator Lambda (lambda-migrator.entry.ts) first and
//-- ships this code only once it succeeds.
const lambdaHandler = new LambdaWrapper(serverFactory, lambdaRequestMapper).handler;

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
