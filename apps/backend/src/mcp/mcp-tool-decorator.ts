import { initFieldMetadata } from "@clairejs/core";
import type { AbstractHttpController, EndpointMetadata } from "@clairejs/server";

//-- Agents call the platform through MCP (POST /agent-runtime/mcp): an endpoint marked @McpTool is one of its tools.
//-- Ported from Prochain's backend, without its OAuth scopes and organisations: here the caller is always one agent, with
//-- the agent session its runtime signs in with, and the endpoint itself decides what that agent may read.
export interface McpToolOptions {
    //-- the name the model sees: lower snake case, 3 to 64 characters
    name: string;
    //-- falls back to the endpoint's @ApiDescription; the tool list fails to build when neither exists
    description?: string;
    //-- input fields the endpoint takes but the tool doesn't offer, as dotted paths
    omit?: string[];
    //-- advertise the output as a bare object instead of the schema of its @ApiResponse
    openOutput?: boolean;
}

export interface McpEndpointMetadata extends EndpointMetadata {
    mcpTool?: McpToolOptions;
}

//-- Read-only tools only for now: the registry refuses an @McpTool on anything but a GET (tool-spec.ts).
export const McpTool = (options: McpToolOptions) => (prototype: AbstractHttpController, propertyKey: string): void => {
    initFieldMetadata<McpEndpointMetadata>(prototype, propertyKey).mcpTool = options;
};
