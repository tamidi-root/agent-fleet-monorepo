import { lambdaRequestMapper, LambdaWrapper } from "@clairejs/server";

import { serverFactory } from "../app";
import { INTERNAL_EVENT_HEADER, INTERNAL_EVENT_KEY, MEMORY_STACK_EVENT_PATH } from "../helpers/internal-events";

interface SocketEvent {
    requestContext: { eventType: string; routeKey: string };
}

interface SnsEvent {
    Records: { EventSource: string; Sns: { TopicArn: string; Message: string } }[];
}

const isSocketEvent = (event: unknown): event is SocketEvent =>
    typeof event === "object" && event !== null && "requestContext" in event &&
    typeof (event as SocketEvent).requestContext === "object" && "eventType" in (event as SocketEvent).requestContext;

const isSnsEvent = (event: unknown): event is SnsEvent =>
    typeof event === "object" && event !== null && "Records" in event && Array.isArray((event as SnsEvent).Records) &&
    (event as SnsEvent).Records[0]?.EventSource === "aws:sns";

//-- SNS (the memory quick-create stack's custom resource) becomes an internal route with a per-process key;
//-- everything else as Claire maps it
export const requestMapper = (event: unknown) => {
    if (isSnsEvent(event)) {
        const { TopicArn, Message } = event.Records[0].Sns;
        return {
            method: "post",
            rawPath: MEMORY_STACK_EVENT_PATH,
            headers: { [INTERNAL_EVENT_HEADER]: INTERNAL_EVENT_KEY },
            body: { topicArn: TopicArn, message: Message },
        };
    }
    return lambdaRequestMapper(event);
};

//-- Migrations are not run here: the deploy runs the migrator Lambda (lambda-migrator.entry.ts) first and
//-- ships this code only once it succeeds.
const lambdaHandler = new LambdaWrapper(serverFactory, requestMapper).handler;

//-- The WebSocket API (wss.<domain>, the console's live events) checks the response against the v1 proxy shape:
//-- `cookies` (an HTTP API field) makes it answer the client with a 502. Every other event's response as it is.
export const shapeResponse = (event: unknown, response: unknown) => {
    if (isSocketEvent(event) && typeof response === "object" && response !== null && "cookies" in response) {
        const { cookies: _cookies, ...socketResponse } = response;
        return socketResponse;
    }
    return response;
};

//-- One function for everything, as in myshop-v2: HTTP API, WebSocket API, scheduled jobs (EventBridge
//-- Scheduler events are Claire job requests, mapped by lambdaRequestMapper to the @Job handlers) and SNS.
export const handler = async (event: unknown) => shapeResponse(event, await lambdaHandler(event));
