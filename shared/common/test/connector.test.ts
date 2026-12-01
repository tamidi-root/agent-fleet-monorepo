import { describe, expect, it } from "vitest";

import { catalogEntry, checkConnectorDetails, CONNECTOR_CATALOG, ConnectorTransport } from "../src/connector";

describe("the connector catalog", () => {
    it("is data: unique ids, guidance for the agents, a signed image for each local server", () => {
        expect(new Set(CONNECTOR_CATALOG.map((entry) => entry.id)).size).toBe(CONNECTOR_CATALOG.length);
        for (const entry of CONNECTOR_CATALOG) {
            expect(entry.guidance.length).toBeGreaterThan(40);
            if (entry.transport === ConnectorTransport.LOCAL) expect(entry.image).toMatchObject({ image: expect.any(String), port: expect.any(Number) });
        }
    });

    it("checks a connector's details against its entry's fields", () => {
        const remote = catalogEntry("mcp-remote")!;
        expect(checkConnectorDetails(remote, { url: " https://mcp.example.com/mcp ", notes: "", extra: "dropped" })).toEqual({ details: { url: "https://mcp.example.com/mcp" } });
        expect(checkConnectorDetails(remote, {})).toEqual({ error: "url is required" });
        expect(checkConnectorDetails(remote, { url: "ftp://x" })).toEqual({ error: "url must be an http(s) URL" });
        expect(checkConnectorDetails(catalogEntry("mcp-git")!, null)).toEqual({ details: {} });
    });
});
