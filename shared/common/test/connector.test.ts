import { describe, expect, it } from "vitest";

import { catalogEntry, checkConnectorDetails, CONNECTOR_CATALOG, ConnectorAccess, GIT_KINDS } from "../src/connector";
import { Role } from "../src/roles";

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
        expect(checkConnectorDetails(catalogEntry("jira")!, null)).toEqual({ error: "site is required" });
    });

    it("gives a code host's PM its API and an engineer git only, with the host's skills for the PM", () => {
        for (const [id, skill] of [
            ["github", "release-watch-github"],
            ["azure-devops", "release-watch-azure-devops"],
        ]) {
            const entry = catalogEntry(id)!;
            expect(GIT_KINDS).toContain(entry.kind);
            expect(entry.access).toEqual({ [Role.SECRETARY]: ConnectorAccess.NONE, [Role.PROJECT_MANAGER]: ConnectorAccess.READ_WRITE, [Role.ENGINEER]: ConnectorAccess.GIT });
            expect(entry.skills).toEqual([skill]);
            expect(entry.guidance).toMatch(/SSH key/);
            expect(entry.guidance).toMatch(/never opens/);
        }
        //-- git-only access is a code host's alone
        for (const entry of CONNECTOR_CATALOG.filter((item) => !GIT_KINDS.includes(item.kind))) {
            expect(Object.values(entry.access)).not.toContain(ConnectorAccess.GIT);
            expect(entry.skills).toBeUndefined();
        }
    });
});
