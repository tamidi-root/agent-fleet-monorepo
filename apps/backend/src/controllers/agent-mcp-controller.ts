import { AbstractDbAdapter } from "@clairejs/orm";
import { AbstractHttpController, Controller, Del, Get, type HttpRequest, Post, Raw, ResponseBuilder } from "@clairejs/server";
import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { WebStandardStreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js";
import { CallToolRequestSchema, type CallToolResult, ListToolsRequestSchema } from "@modelcontextprotocol/sdk/types.js";

import { WORK_PROJECT_HEADER } from "common";

import { config } from "../config/config";
import { fromFetchResponse, toFetchRequest } from "../mcp/http-bridge";
import { McpDispatcher } from "../mcp/mcp-dispatcher";
import { AgentLoopService } from "../services/agent-loop-service";

const MCP_PATH = "/agent-runtime/mcp";

//-- The platform as MCP tools, for agents (ported from Prochain's backend): every endpoint marked @McpTool, called with
//-- the agent session its runtime signs in with. Stateless and JSON only: one SDK server and transport per POST, no
//-- session, no SSE (the API runs as a Lambda). The caller is checked here, and again by each endpoint a tool call is
//-- dispatched to, so a tool reads nothing the agent's own REST call couldn't.
@Controller()
export class AgentMcpController extends AbstractHttpController {
    constructor(
        protected readonly db: AbstractDbAdapter,
        private readonly loop: AgentLoopService,
        private readonly dispatcher: McpDispatcher,
    ) {
        super(db);
    }

    private methodNotAllowed() {
        return ResponseBuilder.json({ error: "method_not_allowed" }).status(405).header("Allow", "POST").get();
    }

    @Get(MCP_PATH)
    async getMcp() {
        return this.methodNotAllowed();
    }

    @Del(MCP_PATH)
    async deleteMcp() {
        return this.methodNotAllowed();
    }

    @Post(MCP_PATH)
    async postMcp(@Raw() req: HttpRequest) {
        await this.loop.caller(req);
        const authorization = String(req.headers["authorization"] || "");
        //-- the project of the work the tools are called for goes on to each tool's endpoint
        const project = String(req.headers[WORK_PROJECT_HEADER] || "");
        const forward: Record<string, string> = project ? { [WORK_PROJECT_HEADER]: project } : {};
        const body = req.getBody<unknown>();

        const server = new Server({ name: "agent-fleet", version: "1.0.0" }, { capabilities: { tools: {} } });
        server.setRequestHandler(ListToolsRequestSchema, async () => ({ tools: await this.dispatcher.listTools() }));
        server.setRequestHandler(CallToolRequestSchema, async (request): Promise<CallToolResult> => await this.dispatcher.callTool(request.params.name, request.params.arguments ?? {}, authorization, forward));

        const transport = new WebStandardStreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true });
        try {
            await server.connect(transport);
            const response = await transport.handleRequest(toFetchRequest({ url: `${config.API_PUBLIC_URL}${MCP_PATH}`, method: "post", headers: req.headers, body }), { parsedBody: body });
            const bridged = await fromFetchResponse(response);
            const builder = ResponseBuilder.json(bridged.value).status(bridged.status);
            for (const [name, value] of Object.entries(bridged.headers)) {
                //-- ResponseBuilder.json sets the content type itself
                if (name !== "content-type") builder.header(name, value);
            }
            return builder.get();
        } finally {
            await transport.close();
            await server.close();
        }
    }
}
