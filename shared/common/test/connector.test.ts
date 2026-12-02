import { describe, expect, it } from "vitest";

import { catalogEntry, checkConnectorDetails, CONNECTOR_CATALOG } from "../src/connector";

describe("the connector catalog", () => {
    it("is data: unique ids, guidance for the agents", () => {
        expect(new Set(CONNECTOR_CATALOG.map((entry) => entry.id)).size).toBe(CONNECTOR_CATALOG.length);
        for (const entry of CONNECTOR_CATALOG) {
            expect(entry.guidance.length).toBeGreaterThan(40);
        }
    });

    it("checks a connector's details against its entry's fields", () => {
        const remote = catalogEntry("mcp-remote")!;
        expect(checkConnectorDetails(remote, { url: " https://mcp.example.com/mcp ", notes: "", extra: "dropped" })).toEqual({ details: { url: "https://mcp.example.com/mcp" } });
        //-- no URL: the agents install the server themselves (the notes say how)
        expect(checkConnectorDetails(remote, { notes: "npx -y @acme/mcp" })).toEqual({ details: { notes: "npx -y @acme/mcp" } });
        expect(checkConnectorDetails(remote, { url: "ftp://x" })).toEqual({ field: "url", error: "url must be an http(s) URL" });
        expect(checkConnectorDetails(catalogEntry("slack")!, null)).toEqual({ error: "workspace is required" });
    });
});
