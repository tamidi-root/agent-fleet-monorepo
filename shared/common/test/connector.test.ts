import { describe, expect, it } from "vitest";

import { catalogEntry, checkConnectorDetails, checkFields, CONNECTOR_CATALOG, CONNECTOR_CHOICES, ConnectorAccess, ConnectorAuth, fillTemplate, GIT_KINDS, isGivenPerAgent, LOOPBACK_CALLBACK, tokenServerOf } from "../src/connector";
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
        expect(CONNECTOR_CHOICES.map((entry) => entry.id)).toEqual(["github", "azure-devops", "atlassian", "notion", "plane", "imap", "google-chat-read"]);
        //-- an inbox (docs/agent-mail-plan.md): no sign-in, no server, no picker, no role access; given per agent
        const imap = catalogEntry("imap")!;
        expect(imap).toMatchObject({ mail: true, auth: ConnectorAuth.SHARED });
        expect(imap.signIn ?? imap.serverUrl ?? imap.local ?? imap.pickers).toBeUndefined();
        expect(Object.values(imap.access).every((access) => access === "NONE")).toBe(true);
        expect(imap.fields.find((field) => field.key === "password")?.kind).toBe("secret");
        expect(checkConnectorDetails(imap, { host: "imap.gmail.com", port: "993", security: "tls", user: "me@gmail.com", password: "abcd efgh ijkl mnop" })).toMatchObject({ details: { host: "imap.gmail.com" } });
        expect(checkConnectorDetails(imap, { host: "imap.gmail.com", port: "70000", security: "tls", user: "me@gmail.com", password: "x" })).toMatchObject({ field: "port" });
        expect(checkConnectorDetails(imap, { host: "not a host", port: "993", security: "tls", user: "me@gmail.com", password: "x" })).toMatchObject({ field: "host" });
        expect(checkConnectorDetails(imap, { host: "imap.gmail.com", port: "993", security: "plain", user: "me@gmail.com", password: "x" })).toMatchObject({ field: "security" });
        //-- the tenant owner's Google Chat (design/google-chat-read-plan.md): our confidential Google client, no server, no
        //-- picker, no role access; given per agent; its secret is the platform's, never in the catalog
        const chat = catalogEntry("google-chat-read")!;
        expect(chat).toMatchObject({ chat: true, auth: ConnectorAuth.SHARED, fields: [], signIn: { client: "catalog", secret: "GOOGLE_CHAT_CLIENT_SECRET", checkScopes: true, lapsesAfterDays: 7, params: { access_type: "offline", prompt: "consent" } } });
        expect(chat.signIn!.clientSecret ?? chat.serverUrl ?? chat.local ?? chat.pickers).toBeUndefined();
        expect(chat.signIn!.scopes).toContain("https://www.googleapis.com/auth/chat.messages.readonly");
        expect(Object.values(chat.access).every((access) => access === "NONE")).toBe(true);
        expect([imap, chat].every(isGivenPerAgent)).toBe(true);
        expect(CONNECTOR_CHOICES.filter(isGivenPerAgent).map((entry) => entry.id)).toEqual(["imap", "google-chat-read"]);
        for (const entry of CONNECTOR_CHOICES.filter((item) => !isGivenPerAgent(item))) {
            expect(entry.auth).toBe(ConnectorAuth.SHARED);
            expect(entry.signIn).toBeDefined();
            expect(entry.serverUrl ? /^https:\/\//.test(fillTemplate(entry.serverUrl, Object.fromEntries(entry.fields.map((field) => [field.key, field.default])))) : !!entry.local).toBe(true);
            expect(entry.pickers?.length).toBeGreaterThan(0);
        }
        expect(catalogEntry("atlassian")!.pickers!.map((picker) => picker.key)).toEqual(["jiraProjects", "confluenceSpaces"]);
        expect(catalogEntry("mcp-remote")).toBeUndefined();
        //-- Plane: its MCP server's address typed in (Plane Cloud's by default, or a self-hosted one), signed in like Atlassian
        const plane = catalogEntry("plane")!;
        expect(plane).toMatchObject({ serverUrl: "{server}", signIn: { client: "dynamic", resource: true }, access: catalogEntry("atlassian")!.access });
        expect(checkConnectorDetails(plane, {})).toEqual({ error: "server is required" });
        expect(checkConnectorDetails(plane, { server: "https://plane.acme.vn/mcp/http/mcp" })).toEqual({ details: { server: "https://plane.acme.vn/mcp/http/mcp" } });
        expect(checkConnectorDetails(plane, { server: "http://plane.acme.vn/mcp/http/mcp" })).toMatchObject({ field: "server" });
        expect(plane.pickers![0]).toMatchObject({ key: "planeProjects", listing: { tool: "project", args: { action: "list" }, items: "results", id: "id", cursor: { arg: "cursor", next: "next_cursor" } } });
        expect(plane.pickers![0].scopeArgs.workitem).toEqual(["project_id"]);
        //-- Plane's servers take only localhost callbacks: a sign-in that lands there, or a personal access token
        expect(plane.signIn).toMatchObject({ scopes: [], loopback: true, token: { headers: { "x-workspace-slug": "{workspace}" }, check: { tool: "project" } } });
        expect(LOOPBACK_CALLBACK).toMatch(/^http:\/\/localhost:\d+\//);
        expect(tokenServerOf(plane.signIn!.token!, "https://mcp.plane.so/http/mcp")).toBe("https://mcp.plane.so/http/api-key/mcp");
        expect(tokenServerOf(plane.signIn!.token!, "https://plane.acme.vn/mcp/http/mcp/")).toBe("https://plane.acme.vn/mcp/http/api-key/mcp");
        expect(tokenServerOf(plane.signIn!.token!, "https://pm-mcp.acme.vn/mcp")).toBe("https://pm-mcp.acme.vn/mcp");
        expect(checkFields(plane.signIn!.token!.fields, { workspace: "my-team" })).toEqual({ details: { workspace: "my-team" } });
        expect(checkFields(plane.signIn!.token!.fields, { workspace: "my team" })).toMatchObject({ field: "workspace" });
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

describe("a mail domain", () => {
    it("is read from a domain or an address; a provider is known by its server", async () => {
        const { mailDomainOf, mailProviderOfHost, MailProvider } = await import("../src/mail");
        expect(mailDomainOf(" Me@Company.COM ")).toBe("company.com");
        expect(mailDomainOf("company.com.")).toBe("company.com");
        expect(mailDomainOf("localhost")).toBe("");
        expect(mailDomainOf("not a domain")).toBe("");
        expect(mailProviderOfHost("aspmx.l.google.com.")).toBe(MailProvider.GOOGLE);
        expect(mailProviderOfHost("imap.gmail.com")).toBe(MailProvider.GOOGLE);
        expect(mailProviderOfHost("company-com.mail.protection.outlook.com")).toBe(MailProvider.MICROSOFT);
        expect(mailProviderOfHost("mail.company.com")).toBeUndefined();
        expect(mailProviderOfHost("outlook.office365.com")).toBe(MailProvider.MICROSOFT);
    });
});
