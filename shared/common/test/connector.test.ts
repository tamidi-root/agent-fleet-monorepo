import { describe, expect, it } from "vitest";

import { catalogEntry, checkConnectorDetails, CONNECTOR_CATALOG, CONNECTOR_CHOICES, ConnectorAccess, ConnectorAuth, fillTemplate, GIT_KINDS } from "../src/connector";
import { Role } from "../src/roles";

describe("the connector catalog", () => {
    it("is data: unique ids, guidance for the agents", () => {
        expect(new Set(CONNECTOR_CATALOG.map((entry) => entry.id)).size).toBe(CONNECTOR_CATALOG.length);
        for (const entry of CONNECTOR_CATALOG) {
            expect(entry.guidance.length).toBeGreaterThan(40);
        }
    });

    it("checks a connector's fields by part: details for the agents, the sign-in client for the secretary", () => {
        const github = catalogEntry("github")!;
        expect(checkConnectorDetails(github, { organization: " acme ", clientId: "Iv1.x", extra: "dropped" })).toEqual({ details: { organization: "acme" } });
        expect(checkConnectorDetails(github, { clientId: "Iv1.x", clientSecret: "s" }, "client")).toEqual({ details: { clientId: "Iv1.x", clientSecret: "s" } });
        expect(checkConnectorDetails(github, { clientId: "Iv1.x" }, "client")).toEqual({ error: "clientSecret is required" });
        expect(checkConnectorDetails(catalogEntry("atlassian")!, null)).toEqual({ error: "site is required" });
        expect(checkConnectorDetails(catalogEntry("azure-devops")!, { tenantId: "nope", clientId: "00000000-0000-0000-0000-000000000000" }, "client")).toEqual({ field: "tenantId", error: "tenantId doesn't look right" });
    });

    it("offers only curated connectors, each signed in once and picked per project", () => {
        expect(CONNECTOR_CHOICES.map((entry) => entry.id)).toEqual(["github", "azure-devops", "atlassian", "notion"]);
        for (const entry of CONNECTOR_CHOICES) {
            expect(entry.auth).toBe(ConnectorAuth.SHARED);
            expect(entry.signIn).toBeDefined();
            expect(entry.serverUrl).toMatch(/^https:\/\//);
            expect(entry.pickers?.length).toBeGreaterThan(0);
        }
        expect(catalogEntry("atlassian")!.pickers!.map((picker) => picker.key)).toEqual(["jiraProjects", "confluenceSpaces"]);
        expect(catalogEntry("mcp-remote")).toBeUndefined();
        expect(fillTemplate("https://mcp.dev.azure.com/{organization}/{missing}", { organization: "acme" })).toBe("https://mcp.dev.azure.com/acme/{missing}");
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
            expect(entry.guidance).toMatch(/never open/);
            expect(entry.pickers![0].git).toBe(true);
        }
        //-- git-only access is a code host's alone
        for (const entry of CONNECTOR_CATALOG.filter((item) => !GIT_KINDS.includes(item.kind))) {
            expect(Object.values(entry.access)).not.toContain(ConnectorAccess.GIT);
            expect(entry.skills).toBeUndefined();
        }
    });
});
