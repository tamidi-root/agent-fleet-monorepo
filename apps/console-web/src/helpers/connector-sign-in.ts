import { getAPI } from "@clairejs/client";

import {
    AgentApi,
    AgentStatus,
    type CatalogEntry,
    ConnectorApi,
    type ConnectorClient,
    type ConnectorInfo,
    type ConnectorRequestInfo,
    type ConnectorRequestKind,
    ConnectorRequestStatus,
    contentContext,
    type Envelope,
    fillTemplate,
    isAgentInactive,
    listValues,
    openJson,
    randomBytes,
    Role,
    sealJson,
    tenantReader,
    tenantRecipient,
    tenantWriter,
    toBase64Url,
} from "common";

import { loadCompanyKeys } from "./agent-keys";
import { requestKeySync } from "./key-sync";
import { unlockedKeys, unlockedTenantId } from "./keys";

//-- Signing in to a connector (docs/connector-sign-in-plan.md §2): OAuth with PKCE in this browser, but the code is
//-- exchanged by the secretary's computer, never here or by the platform. What the secretary reads is sealed here for
//-- the tenant key and the secretary; what it answers is opened here only if the tenant key or the secretary wrote it.

export const CALLBACK_PATH = "/connectors/callback";
export const redirectUri = () => `${window.location.origin}${CALLBACK_PATH}`;

//-- random id chosen before sealing (16–32 base64url characters)
export const newRef = () => toBase64Url(randomBytes(16)).slice(0, 22);

const POLL_MS = 2_000;
//-- registering a client or listing a picker: the secretary's computer answers at once when it's on
export const QUICK_WAIT_MS = 60_000;
//-- a sign-in code usually expires within about ten minutes
export const EXCHANGE_WAIT_MS = 10 * 60_000;

//-- the company's secretary, if it's active
export const findSecretary = async () => {
    const agents = (await getAPI(AgentApi).listAgents())?.agents || [];
    return agents.find((agent) => agent.role === Role.SECRETARY && agent.status !== AgentStatus.DELETED && !isAgentInactive(agent.status));
};

//-- the secretary has no key yet (no computer): it can't read what is sealed for it
export class SecretaryUnreachable extends Error {}

//-- for the tenant key and the secretary; `required`: refused when the secretary has no key yet (otherwise key sync
//-- adds it later)
const sealForSecretary = async (value: unknown, context: string, secretaryId: string, required: boolean): Promise<Envelope> => {
    const readers = (await loadCompanyKeys()).recipientsOf([secretaryId]);
    if (required && !readers.length) throw new SecretaryUnreachable();
    requestKeySync();
    const keys = unlockedKeys();
    return sealJson(value, { context, recipients: [tenantRecipient(keys), ...readers], writer: tenantWriter(keys) });
};

//-- the sign-in client a secretary registered (any of the company's agents' keys: an earlier secretary may have
//-- registered it)
export const openConnectorClient = async (ref: string, envelope: Envelope): Promise<ConnectorClient | undefined> => {
    try {
        const value = await openJson(envelope, { context: contentContext.connector(unlockedTenantId(), ref, "client"), reader: tenantReader(unlockedKeys()), verify: (await loadCompanyKeys()).verify });
        if (!value || typeof value !== "object") return undefined;
        const client: ConnectorClient = { clientId: "" };
        for (const [key, item] of Object.entries(value)) if (typeof item === "string") client[key] = item;
        return client.clientId ? client : undefined;
    } catch {
        return undefined;
    }
};

//-- ask the secretary: the input sealed for the tenant key and the secretary under the request's own ref
export const askSecretary = async (connector: Pick<ConnectorInfo, "id" | "ref">, secretaryId: string, kind: ConnectorRequestKind, options: { input?: unknown; pickerKey?: string } = {}) => {
    const requestRef = newRef();
    const input = options.input === undefined ? undefined : await sealForSecretary(options.input, contentContext.connectorRequest(unlockedTenantId(), connector.ref, requestRef, "input"), secretaryId, true);
    return await getAPI(ConnectorApi).request(connector.id, { kind, requestRef, ...(options.pickerKey && { pickerKey: options.pickerKey }), ...(input && { input }) });
};

//-- the request once it's done or failed, or as it is when the wait is over
export const waitForRequest = async (connectorId: string, request: ConnectorRequestInfo, waitMs: number, stopped: () => boolean = () => false) => {
    const until = Date.now() + waitMs;
    let current = request;
    while (current.status === ConnectorRequestStatus.PENDING && Date.now() < until && !stopped()) {
        await new Promise((resolve) => setTimeout(resolve, POLL_MS));
        current = (await getAPI(ConnectorApi).getRequest(connectorId, current.id)) || current;
    }
    return current;
};

//-- the secretary's answer, only if the tenant key or that secretary wrote it
export const openRequestOutput = async (ref: string, request: ConnectorRequestInfo, secretaryId: string): Promise<unknown> => {
    if (!request.output) return undefined;
    const keys = await loadCompanyKeys();
    return await openJson(request.output, { context: contentContext.connectorRequest(unlockedTenantId(), ref, request.requestRef, "output"), reader: tenantReader(unlockedKeys()), verify: keys.verifyFrom([secretaryId]) });
};

//-- what the callback needs, kept in this tab while the provider's page is open
export interface PendingSignIn {
    connectorId: string;
    verifier: string;
    state: string;
    redirectUri: string;
}

const PENDING_KEY = "connector-sign-in";

export const takePendingSignIn = (): PendingSignIn | undefined => {
    const raw = sessionStorage.getItem(PENDING_KEY);
    sessionStorage.removeItem(PENDING_KEY);
    if (!raw) return undefined;
    try {
        const value: unknown = JSON.parse(raw);
        if (!value || typeof value !== "object") return undefined;
        const { connectorId, verifier, state, redirectUri: uri } = Object.fromEntries(Object.entries(value));
        return typeof connectorId === "string" && typeof verifier === "string" && typeof state === "string" && typeof uri === "string" ? { connectorId, verifier, state, redirectUri: uri } : undefined;
    } catch {
        return undefined;
    }
};

//-- the provider's sign-in page (OAuth with PKCE) sending the browser back to `redirect`, and what the return needs
export const signInLink = async ({ entry, connector, details, client, redirect }: { entry: CatalogEntry; connector: ConnectorInfo; details: Record<string, string>; client: ConnectorClient; redirect: string }) => {
    const spec = entry.signIn;
    if (!spec) return undefined;
    const values = { ...details, ...client };
    const authorize = client.authorizeUrl || (spec.authorizeUrl && fillTemplate(spec.authorizeUrl, values));
    if (!authorize || !/^https:\/\/[^\s{}]+$/.test(authorize)) return undefined;

    const verifier = toBase64Url(randomBytes(32));
    const challenge = toBase64Url(new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(verifier))));
    const state = toBase64Url(randomBytes(16));
    const pending: PendingSignIn = { connectorId: connector.id, verifier, state, redirectUri: redirect };

    const url = new URL(authorize);
    const scopes = (details.scopes ? listValues(details.scopes) : spec.scopes).map((scope) => fillTemplate(scope, values)).join(" ");
    url.searchParams.set("response_type", "code");
    url.searchParams.set("client_id", client.clientId);
    url.searchParams.set("redirect_uri", pending.redirectUri);
    url.searchParams.set("state", state);
    if (scopes) url.searchParams.set("scope", scopes);
    url.searchParams.set("code_challenge", challenge);
    url.searchParams.set("code_challenge_method", "S256");
    for (const [key, value] of Object.entries(spec.params || {})) url.searchParams.set(key, value);
    if (spec.resource && entry.serverUrl) url.searchParams.set("resource", fillTemplate(entry.serverUrl, details));
    return { url: url.toString(), pending };
};

//-- leaves for the provider's sign-in page; the provider sends the browser back to CALLBACK_PATH
export const startSignIn = async (options: { entry: CatalogEntry; connector: ConnectorInfo; details: Record<string, string>; client: ConnectorClient }) => {
    const link = await signInLink({ ...options, redirect: redirectUri() });
    if (!link) return false;
    sessionStorage.setItem(PENDING_KEY, JSON.stringify(link.pending));
    window.location.assign(link.url);
    return true;
};

//-- the code in the address a loopback sign-in's tab ended on (pasted back by the tenant owner), or why there is none
export const codeFromLoopback = (address: string, pending: PendingSignIn): { code: string } | { error: string } | undefined => {
    let url: URL;
    try {
        url = new URL(address.trim());
    } catch {
        return undefined;
    }
    if (`${url.origin}${url.pathname}` !== pending.redirectUri) return undefined;
    const refused = url.searchParams.get("error");
    if (refused) return { error: url.searchParams.get("error_description") || refused };
    const code = url.searchParams.get("code");
    return code && url.searchParams.get("state") === pending.state ? { code } : undefined;
};

//-- why a sign-in didn't finish, from the callback page to the connector's page
const errorKey = (connectorId: string) => `connector-sign-in-error:${connectorId}`;
export const keepSignInError = (connectorId: string, error: string) => sessionStorage.setItem(errorKey(connectorId), error);
export const readSignInError = (connectorId: string) => sessionStorage.getItem(errorKey(connectorId)) || "";
export const clearSignInError = (connectorId: string) => sessionStorage.removeItem(errorKey(connectorId));
