import { Errors, Register } from "@clairejs/core";
import { AbstractHttpRequestHandler } from "@clairejs/server";

import type { McpEndpointMetadata } from "./mcp-tool-decorator";
import { buildToolSpecs, type McpToolSpec } from "./tool-spec";

//-- Every tool, built once from the mounted endpoints. Lazily, not in init(): the request handler resolves every
//-- controller when it lists the mounted endpoints, and the MCP controller depends on this registry.
@Register()
export class McpToolRegistry {
    private specs?: Promise<McpToolSpec[]>;

    constructor(private readonly httpHandler: AbstractHttpRequestHandler) {}

    async getSpecs(): Promise<McpToolSpec[]> {
        if (!this.specs) {
            this.specs = this.build().catch((error) => {
                //-- a failed build isn't cached as "no tools": the next call tries again
                this.specs = undefined;
                throw error;
            });
        }
        return await this.specs;
    }

    async getSpec(name: string): Promise<McpToolSpec | undefined> {
        return (await this.getSpecs()).find((spec) => spec.name === name);
    }

    private async build(): Promise<McpToolSpec[]> {
        try {
            return buildToolSpecs((await this.httpHandler.getMountedEndpointInfo()) as McpEndpointMetadata[]);
        } catch (error) {
            throw Errors.SYSTEM_ERROR((error as Error).message);
        }
    }
}
