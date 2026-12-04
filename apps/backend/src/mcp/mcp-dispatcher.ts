import { Register } from "@clairejs/core";
import { AbstractHttpRequestHandler } from "@clairejs/server";

import { planToolRequest, toToolResult, type ToolCallResult } from "./dispatch-plan";
import type { JsonSchema } from "./json-schema";
import { McpToolRegistry } from "./mcp-tool-registry";

export interface ToolDescriptor {
    name: string;
    description: string;
    inputSchema: JsonSchema;
    outputSchema?: JsonSchema;
}

@Register()
export class McpDispatcher {
    constructor(
        private readonly registry: McpToolRegistry,
        private readonly httpHandler: AbstractHttpRequestHandler,
    ) {}

    async listTools(): Promise<ToolDescriptor[]> {
        return (await this.registry.getSpecs()).map((spec) => ({
            name: spec.name,
            description: spec.description,
            inputSchema: spec.inputSchema,
            ...(spec.outputSchema && { outputSchema: spec.outputSchema }),
        }));
    }

    //-- the call, as the agent's own GET with the same session (the endpoint checks it and what the agent may read)
    async callTool(name: string, args: Record<string, unknown>, authorization: string, headers: Record<string, string> = {}): Promise<ToolCallResult> {
        const spec = await this.registry.getSpec(name);
        if (!spec) return { isError: true, content: [{ type: "text", text: `Unknown tool: ${name}` }] };
        const request = planToolRequest(spec, args, authorization, headers);
        //-- DispatchHttpData.method is a string; HttpData's is the HttpMethod enum with the same values
        const response = await this.httpHandler.handle(request as unknown as Parameters<AbstractHttpRequestHandler["handle"]>[0]);
        return toToolResult(response);
    }
}
