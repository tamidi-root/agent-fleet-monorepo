import type { DtoMetadata } from "@clairejs/core";

import { dtoToJsonSchema, omitSchemaPaths, type JsonSchema } from "./json-schema";
import type { McpEndpointMetadata } from "./mcp-tool-decorator";

//-- One MCP tool per @McpTool endpoint, from the metadata the framework already holds. Pure, so it is tested with
//-- hand-written metadata; the registry feeds it the mounted endpoints.

export const TOOL_NAME_PATTERN = /^[a-z][a-z0-9_]{2,63}$/;

export type FieldSource = "params" | "query" | "body";

export interface McpToolSpec {
    name: string;
    description: string;
    endpoint: McpEndpointMetadata;
    inputSchema: JsonSchema;
    outputSchema?: JsonSchema;
    //-- where each input property goes when the call becomes an HTTP request again
    fieldSources: Record<string, FieldSource>;
}

const SOURCES: { source: FieldSource; key: "paramDto" | "queryDto" | "bodyDto" }[] = [
    { source: "params", key: "paramDto" },
    { source: "query", key: "queryDto" },
    { source: "body", key: "bodyDto" },
];

const buildSpec = (endpoint: McpEndpointMetadata): McpToolSpec => {
    const tool = endpoint.mcpTool!;
    const label = `MCP tool ${tool.name} (${endpoint.method} ${endpoint.mount})`;

    if (!TOOL_NAME_PATTERN.test(tool.name)) throw new Error(`${label}: name must match ${TOOL_NAME_PATTERN}`);
    //-- agents only read through MCP for now
    if (String(endpoint.method).toLowerCase() !== "get") throw new Error(`${label}: only GET endpoints can be tools`);
    const description = tool.description || endpoint.description;
    if (!description) throw new Error(`${label}: a description is required, on @McpTool or @ApiDescription`);

    const properties: Record<string, JsonSchema> = {};
    const required: string[] = [];
    const fieldSources: Record<string, FieldSource> = {};
    for (const { source, key } of SOURCES) {
        const dto = endpoint[key] as DtoMetadata | undefined;
        if (!dto) continue;
        const schema = dtoToJsonSchema(dto);
        for (const [name, property] of Object.entries(schema.properties ?? {})) {
            if (name in properties) throw new Error(`${label}: field ${name} is declared more than once across params, query and body`);
            properties[name] = property;
            fieldSources[name] = source;
        }
        required.push(...(schema.required ?? []));
    }

    let inputSchema: JsonSchema = { type: "object", properties, additionalProperties: false };
    if (required.length) inputSchema.required = required;
    for (const path of tool.omit ?? []) {
        const head = path.split(".")[0];
        if (!(head in fieldSources)) throw new Error(`${label}: omit path ${path} names no input field`);
        if (head === path) delete fieldSources[head];
    }
    inputSchema = omitSchemaPaths(inputSchema, tool.omit ?? []);

    const responseDto = endpoint.responseDto as DtoMetadata | undefined;
    const outputSchema = responseDto && !responseDto.primitiveType ? (tool.openOutput ? { type: "object" } : dtoToJsonSchema(responseDto, "output")) : undefined;

    return { name: tool.name, description, endpoint, inputSchema, outputSchema, fieldSources };
};

export const buildToolSpecs = (endpoints: McpEndpointMetadata[]): McpToolSpec[] => {
    const specs = endpoints.filter((endpoint) => !!endpoint.mcpTool).map(buildSpec);
    const seen = new Set<string>();
    for (const spec of specs) {
        if (seen.has(spec.name)) throw new Error(`Duplicate MCP tool name: ${spec.name}`);
        seen.add(spec.name);
    }
    return specs;
};
