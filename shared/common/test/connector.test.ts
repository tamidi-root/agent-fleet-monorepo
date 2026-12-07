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

    it("checks a connector's fields: only the catalog's, trimmed", () => {
        const github = catalogEntry("github")!;
        expect(checkConnectorDetails(github, { organization: "acme", extra: "dropped" })).toEqual({ details: {} });
        expect(checkConnectorDetails(catalogEntry("atlassian")!, null)).toEqual({ error: "site is required" });
        expect(checkConnectorDetails(catalogEntry("azure-devops")!, { organization: "acme/x" })).toEqual({ field: "organization", error: "organization doesn't look right" });
    });

    it("offers only curated connectors, each signed in once and picked per project", () => {
        expect(CONNECTOR_CHOICES.map((entry) => entry.id)).toEqual(["github", "azure-devops", "atlassian", "notion"]);
        for (const entry of CONNECTOR_CHOICES) {
            expect(entry.auth).toBe(ConnectorAuth.SHARED);
            expect(entry.signIn).toBeDefined();
            expect(entry.serverUrl ? /^https:\/\//.test(entry.serverUrl) : !!entry.local).toBe(true);
            expect(entry.pickers?.length).toBeGreaterThan(0);
        }
        expect(catalogEntry("atlassian")!.pickers!.map((picker) => picker.key)).toEqual(["jiraProjects", "confluenceSpaces"]);
        expect(catalogEntry("mcp-remote")).toBeUndefined();
        //-- Azure DevOps: our own app, the directory read from the organization, Microsoft's server on the computer
        const azure = catalogEntry("azure-devops")!;
        expect(azure.signIn).toMatchObject({ client: "catalog", clientId: expect.stringMatching(/^[0-9a-f-]{36}$/), discover: { header: "x-vss-resourcetenant", key: "tenantId" } });
        expect(azure.signIn!.scopes.every((scope) => scope === "offline_access" || scope.startsWith("499b84ac-1321-427f-aa17-267ca6975798/vso."))).toBe(true);
        expect(azure.fields.map((field) => field.key)).toEqual(["organization"]);
        expect(azure.local).toMatchObject({ package: "@azure-devops/mcp", tokenEnv: "ADO_MCP_AUTH_TOKEN" });
        expect(azure.local!.args).toEqual(expect.arrayContaining(["{organization}", "envvar", "core", "repositories", "pipelines"]));
        //-- GitHub: our own app with the device flow (no secret), installed on the organization first; Actions tools asked for
        const github = catalogEntry("github")!;
        expect(github.signIn).toMatchObject({ client: "catalog", flow: "device", clientId: expect.stringMatching(/^Iv23/), deviceUrl: "https://github.com/login/device/code" });
        expect(github.signIn!.installUrl).toMatch(/^https:\/\/github\.com\/apps\/[a-z0-9-]+\/installations\/new$/);
        expect(github.fields).toEqual([]);
        const repositories = github.pickers![0].listing;
        expect(repositories).toMatchObject({ url: "https://api.github.com/user/installations", items: "installations", id: "id" });
        expect(repositories.each).toMatchObject({ url: "https://api.github.com/user/installations/{parent.id}/repositories", id: "full_name", own: true });
        expect(github.serverHeaders?.["X-MCP-Toolsets"]).toContain("actions");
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
