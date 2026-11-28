import { createServer } from "node:http";
import type { APIGatewayProxyEventV2, APIGatewayProxyStructuredResultV2 } from "aws-lambda";

import { config } from "../config/config";
import { handleHttp } from "../handlers/routes";

//-- Local dev server for the HTTP routes (including /hooks/*).
const server = createServer(async (req, res) => {
    const url = new URL(req.url ?? "/", `http://${req.headers.host}`);
    const chunks: Buffer[] = [];
    for await (const chunk of req) chunks.push(chunk as Buffer);

    const event = {
        rawPath: url.pathname,
        headers: req.headers as Record<string, string>,
        body: Buffer.concat(chunks).toString(),
        requestContext: { http: { method: req.method ?? "GET", path: url.pathname } },
    } as unknown as APIGatewayProxyEventV2;

    const result = (await handleHttp(event)) as APIGatewayProxyStructuredResultV2;
    res.writeHead(result.statusCode ?? 200, result.headers as Record<string, string>);
    res.end(result.body);
});

server.listen(config.PORT, () => console.log(`backend listening on http://localhost:${config.PORT}`));
