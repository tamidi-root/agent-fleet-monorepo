import type { APIGatewayProxyEventV2, APIGatewayProxyWebsocketEventV2 } from "aws-lambda";

import { isJobEvent, runJob } from "../handlers/jobs";
import { handleHttp } from "../handlers/routes";
import { handleSocket } from "../handlers/socket";

//-- One function for everything, as in myshop-v2: HTTP API, WebSocket API and scheduled jobs.
export const handler = async (event: APIGatewayProxyEventV2 | APIGatewayProxyWebsocketEventV2 | unknown) => {
    if (isJobEvent(event)) {
        return runJob(event);
    }
    const ws = event as APIGatewayProxyWebsocketEventV2;
    if (ws?.requestContext && "eventType" in ws.requestContext) {
        return handleSocket(ws.requestContext.routeKey);
    }
    return handleHttp(event as APIGatewayProxyEventV2);
};
