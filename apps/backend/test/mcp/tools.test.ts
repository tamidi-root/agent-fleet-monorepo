import { getObjectMetadata } from "@clairejs/core";
import { describe, expect, it } from "vitest";

import { AgentLoopController } from "../../src/controllers/agent-loop-controller";
import { PlatformToolsController } from "../../src/controllers/platform-tools-controller";
import { planToolRequest, toToolResult } from "../../src/mcp/dispatch-plan";
import type { McpEndpointMetadata } from "../../src/mcp/mcp-tool-decorator";
import { buildToolSpecs } from "../../src/mcp/tool-spec";

//-- the endpoints as the request handler mounts them (each controller's metadata, mount included)
const endpoints = [AgentLoopController, PlatformToolsController].flatMap((controller) => (getObjectMetadata(controller) as unknown as { fields: McpEndpointMetadata[] }).fields);
const specs = buildToolSpecs(endpoints);

describe("the platform's MCP tools for agents", () => {
    it("are exactly these, all read-only", () => {
        expect(specs.map((spec) => spec.name).sort()).toEqual(["get_company", "get_member", "get_owner", "get_project", "get_task", "list_connectors", "list_knowledge", "list_members", "list_my_tasks", "list_projects"]);
        for (const spec of specs) {
            expect(String(spec.endpoint.method).toLowerCase()).toBe("get");
            expect(spec.endpoint.mount.startsWith("/agent-runtime/")).toBe(true);
            expect(spec.description.length).toBeGreaterThan(20);
        }
    });

    it("take the path's id as their input", () => {
        const member = specs.find((spec) => spec.name === "get_member")!;
        expect(member.inputSchema.required).toEqual(["id"]);
        expect(member.fieldSources).toEqual({ id: "params" });
        const request = planToolRequest(member, { id: "6b0f62bc" }, "Bearer agent-session");
        expect(request).toMatchObject({ method: "get", fullPath: "/agent-runtime/lookup/members/6b0f62bc", headers: { authorization: "Bearer agent-session" } });
        expect(specs.find((spec) => spec.name === "list_members")!.inputSchema.properties).toEqual({});
    });

    it("refuse a tool that writes", () => {
        const write = { ...endpoints.find((endpoint) => endpoint.mcpTool?.name === "get_company")!, method: "post" } as McpEndpointMetadata;
        expect(() => buildToolSpecs([write])).toThrow(/only GET/);
    });

    it("turn an endpoint's error into a tool error", () => {
        expect(toToolResult({ code: 404, value: { name: "NOT_FOUND", message: "No such member" } })).toEqual({ isError: true, content: [{ type: "text", text: "NOT_FOUND: No such member" }] });
        expect(toToolResult({ code: 200, value: { name: "Tamidi" } })).toMatchObject({ structuredContent: { name: "Tamidi" } });
    });
});
