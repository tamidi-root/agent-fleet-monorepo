import { createHash } from "node:crypto";

import { Register } from "@clairejs/core";
import { AbstractDbAdapter, type ITransaction } from "@clairejs/orm";
import { AbstractService } from "@clairejs/server";

import {
    Agent,
    catalogEntry,
    Connector,
    ConnectorRequest,
    type ConnectorRequestInfo,
    ConnectorRequestKind,
    ConnectorRequestStatus,
    type ConnectorSignInStateBody,
    type CreateConnectorRequestBody,
    type FinishConnectorRequestBody,
    Project,
    ProjectConnector,
    RealtimeEventType,
    Role,
    type RuntimeConnectorRequest,
    type SaveConnectorTokenBody,
    SignInState,
} from "common";

import { Errors } from "../utils/errors";
import type { AgentCaller } from "./agent-loop-service";
import { ConnectorService, isSealed, keeperOf, keeps } from "./connector-service";
import { clearable } from "./project-service";
import { AgentWakeService } from "./realtime/agent-wake-service";
import { RealtimeEventService } from "./realtime/realtime-event-service";

const REF = /^[A-Za-z0-9_-]{16,32}$/;
const MINUTE = 60 * 1000;
//-- a sign-in code expires within about ten minutes; a listing is for the tenant owner waiting on the form
const EXPIRES_IN: Record<ConnectorRequestKind, number> = {
    [ConnectorRequestKind.REGISTER]: 10 * MINUTE,
    [ConnectorRequestKind.EXCHANGE]: 10 * MINUTE,
    [ConnectorRequestKind.LIST]: 5 * MINUTE,
    //-- the code is asked for at once; the wait for the tenant owner's approval is the secretary's, not the request's
    [ConnectorRequestKind.DEVICE]: 5 * MINUTE,
    //-- checked with one call at once
    [ConnectorRequestKind.TOKEN]: 5 * MINUTE,
};
//-- what replaces the connector's token: it waits for the secretary meanwhile, and a failure puts the sign-in back
const SIGNS_IN = [ConnectorRequestKind.EXCHANGE, ConnectorRequestKind.TOKEN];
const EXPIRED = "expired";

export const connectorRequestInfo = (request: ConnectorRequest): ConnectorRequestInfo => ({
    id: request.id,
    requestRef: request.requestRef,
    connectorId: request.connectorId,
    kind: request.kind,
    status: request.status,
    ...(request.pickerKey && { pickerKey: request.pickerKey }),
    ...(request.output && { output: request.output }),
    ...(request.error && { error: request.error }),
});

//-- The work the console asks of the secretary for a connector's sign-in (docs/connector-sign-in-plan.md §2–§4):
//-- register a client, exchange a sign-in code, list a picker's items; and the tokens the secretary keeps. The platform
//-- only carries sealed parts between the tenant owner's browser and the secretary's computer: it reads none of them.
//-- What waits for the secretary reaches it on its wake socket once committed (its config poll is the fallback).
@Register()
export class ConnectorRequestService extends AbstractService {
    constructor(
        protected readonly db: AbstractDbAdapter,
        private readonly connectors: ConnectorService,
        private readonly wake: AgentWakeService,
        private readonly realtime: RealtimeEventService,
    ) {
        super(db);
    }

    //-- the tenant owner's consoles: a sign-in was lost or made again (the side menu's badge, the connectors list)
    private async signInChanged(tenantId: string, tx: ITransaction) {
        await this.realtime.publish(tenantId, RealtimeEventType.CONNECTORS, { tx });
    }

    //-- best effort, once the transaction this write is in is committed (or now, without one)
    private async signal(tx: ITransaction | undefined, agentIds: string[]) {
        if (!agentIds.length) return;
        const send = () => this.wake.configChanged({ agentIds }).catch(() => undefined);
        if (typeof tx?.commit !== "function") {
            await send();
            return;
        }
        const commit = tx.commit.bind(tx);
        tx.commit = async () => {
            await commit();
            await send();
        };
    }

    private async keeperOf(tenantId: string, tx?: ITransaction) {
        return keeperOf(await this.db.use(Agent, tx).getRecords({ _eq: { tenantId, role: Role.SECRETARY } }, { projection: ["id", "role", "status"] }));
    }

    //-- the runtime's calls here are the keeper's alone
    private requireKeeper({ agent }: AgentCaller) {
        if (!keeperOf([agent])) throw Errors.ACCESS_DENIED("Only the secretary keeps the connectors' sign-in");
    }

    //-- a connector the keeper keeps (active, with a sign-in), of the caller's company
    private async requireKept(tenantId: string, id: string, tx?: ITransaction) {
        const connector = await this.connectors.requireConnector(tenantId, id, tx);
        if (!keeps(connector)) throw Errors.BAD_USER_INPUT("This connector isn't signed in to (it is paused, or has no sign-in)");
        return connector;
    }

    //-- every agent that gets the connector on its card (its sign-in state and token changed), but the one that changed it
    private async holders(tenantId: string, connector: Connector, except: string, tx?: ITransaction) {
        const [assignments, projects, agents] = await Promise.all([
            this.db.use(ProjectConnector, tx).getRecords({ _eq: { tenantId } }),
            this.db.use(Project, tx).getRecords({ _eq: { tenantId } }, { projection: ["id", "pmId", "engineerIds"] }),
            this.db.use(Agent, tx).getRecords({ _eq: { tenantId } }, { projection: ["id", "name", "role", "status"] }),
        ]);
        return this.connectors
            .allowed(connector, assignments, projects, agents)
            .map((agent) => agent.id)
            .filter((id) => id !== except);
    }

    //-- a sign-in that didn't finish: back to what it was before the tenant owner signed in
    private async signInFailed(connector: Connector, tx?: ITransaction) {
        if (connector.signInState !== SignInState.WAITING) return;
        await this.db.use(Connector, tx).updateById(connector.id, { signInState: connector.secret ? SignInState.NEEDS_SIGN_IN : SignInState.NOT_SIGNED_IN });
    }

    //-- the console ------------------------------------------------------------------------------------------------------

    async create(tenantId: string, connectorId: string, body: CreateConnectorRequestBody, tx: ITransaction) {
        const connector = await this.requireKept(tenantId, connectorId, tx);
        const entry = catalogEntry(connector.catalogId);
        if (!REF.test(body.requestRef)) throw Errors.BAD_USER_INPUT("A ref is 16–32 base64url characters");
        if (!Object.values(ConnectorRequestKind).includes(body.kind)) throw Errors.BAD_USER_INPUT("A request registers a client, exchanges a code, lists, starts a device sign-in or gives a token");
        if (body.input && !isSealed(body.input)) throw Errors.BAD_USER_INPUT("The input comes sealed");
        if (await this.db.use(ConnectorRequest, tx).getOne({ _eq: { connectorId: connector.id, requestRef: body.requestRef } }, { projection: ["id"] })) throw Errors.BAD_USER_INPUT("That ref is taken");
        if (body.kind === ConnectorRequestKind.LIST) {
            if (!body.pickerKey || !entry?.pickers?.some((picker) => picker.key === body.pickerKey)) throw Errors.BAD_USER_INPUT("Unknown picker for this connector");
            if (connector.signInState !== SignInState.SIGNED_IN) throw Errors.BAD_USER_INPUT("Sign in to the connector first");
        } else if (body.kind === ConnectorRequestKind.DEVICE) {
            if (entry?.signIn?.flow !== "device") throw Errors.BAD_USER_INPUT("This connector signs in on the provider's page, not with a code");
        } else if (!body.input) {
            throw Errors.BAD_USER_INPUT("The input is needed");
        }
        if (body.kind === ConnectorRequestKind.REGISTER && (!entry?.signIn || entry.signIn.flow === "device")) throw Errors.BAD_USER_INPUT("This connector needs no client registered");
        if (body.kind === ConnectorRequestKind.TOKEN && !entry?.signIn?.token) throw Errors.BAD_USER_INPUT("This connector doesn't take a personal access token");
        const keeper = await this.keeperOf(tenantId, tx);
        if (!keeper) throw Errors.SECRETARY_REQUIRED("Hire a secretary first: it keeps the connector's sign-in");

        const request = await this.db.use(ConnectorRequest, tx).createOne({
            tenantId,
            connectorId: connector.id,
            requestRef: body.requestRef,
            kind: body.kind,
            status: ConnectorRequestStatus.PENDING,
            ...(body.kind === ConnectorRequestKind.LIST && { pickerKey: body.pickerKey }),
            ...(body.input && { input: body.input }),
            expiresAt: Date.now() + EXPIRES_IN[body.kind],
        });
        if (SIGNS_IN.includes(body.kind)) await this.db.use(Connector, tx).updateById(connector.id, { signInState: SignInState.WAITING });
        await this.signal(tx, [keeper.id]);
        return connectorRequestInfo(request);
    }

    //-- one past its time without an answer is failed (and stays so)
    async get(tenantId: string, connectorId: string, id: string) {
        const request = await this.db.use(ConnectorRequest).getById(id).catch(() => undefined);
        if (!request || request.tenantId !== tenantId || request.connectorId !== connectorId) throw Errors.NOT_FOUND("Request not found");
        if (request.status === ConnectorRequestStatus.PENDING && request.expiresAt <= Date.now()) {
            await this.db.use(ConnectorRequest).updateById(request.id, { status: ConnectorRequestStatus.FAILED, error: EXPIRED });
            if (SIGNS_IN.includes(request.kind)) {
                const connector = await this.db.use(Connector).getById(request.connectorId).catch(() => undefined);
                if (connector) await this.signInFailed(connector);
            }
            return connectorRequestInfo({ ...request, status: ConnectorRequestStatus.FAILED, error: EXPIRED });
        }
        return connectorRequestInfo(request);
    }

    //-- the secretary ----------------------------------------------------------------------------------------------------

    private async pendingOf(tenantId: string) {
        const now = Date.now();
        return (await this.db.use(ConnectorRequest).getRecords({ _eq: { tenantId, status: ConnectorRequestStatus.PENDING } }, { order: [{ createdAt: "asc" }] })).filter((request) => request.expiresAt > now);
    }

    async pending(caller: AgentCaller): Promise<RuntimeConnectorRequest[]> {
        this.requireKeeper(caller);
        const requests = await this.pendingOf(caller.tenant.id);
        const connectors = requests.length ? await this.db.use(Connector).getByIds([...new Set(requests.map((request) => request.connectorId))], { projection: ["id", "ref", "status", "catalogId"] }) : [];
        return requests.flatMap((request) => {
            const connector = connectors.find((item) => item.id === request.connectorId && keeps(item));
            return connector
                ? [
                      {
                          id: request.id,
                          requestRef: request.requestRef,
                          connectorId: connector.id,
                          connectorRef: connector.ref,
                          kind: request.kind,
                          ...(request.pickerKey && { pickerKey: request.pickerKey }),
                          ...(request.input && { input: request.input }),
                      },
                  ]
                : [];
        });
    }

    //-- the secretary's config version for its requests: it changes when one waits that it hasn't seen
    async versionFor(tenantId: string, agent: Pick<Agent, "role" | "status">) {
        if (!keeperOf([agent])) return undefined;
        const ids = (await this.pendingOf(tenantId)).map((request) => request.id);
        return ids.length ? createHash("sha256").update(ids.join(",")).digest("base64url").slice(0, 16) : undefined;
    }

    async finish(caller: AgentCaller, id: string, body: FinishConnectorRequestBody, tx: ITransaction) {
        this.requireKeeper(caller);
        const request = await this.db.use(ConnectorRequest, tx).getById(id).catch(() => undefined);
        if (!request || request.tenantId !== caller.tenant.id) throw Errors.NOT_FOUND("Request not found");
        if (request.status !== ConnectorRequestStatus.PENDING) throw Errors.REQUEST_FINISHED("The request is already finished");
        if (![ConnectorRequestStatus.DONE, ConnectorRequestStatus.FAILED].includes(body.status)) throw Errors.BAD_USER_INPUT("A request finishes DONE or FAILED");
        if (body.output && !isSealed(body.output)) throw Errors.BAD_USER_INPUT("The output comes sealed");
        await this.db.use(ConnectorRequest, tx).updateById(request.id, {
            status: body.status,
            ...(body.output && { output: body.output }),
            ...(body.status === ConnectorRequestStatus.FAILED && { error: (body.error || "failed").slice(0, 500) }),
        });
        if (SIGNS_IN.includes(request.kind) && body.status === ConnectorRequestStatus.FAILED) {
            const connector = await this.db.use(Connector, tx).getById(request.connectorId).catch(() => undefined);
            if (connector) await this.signInFailed(connector, tx);
        }
    }

    //-- A token pair after an exchange or a refresh. The version is checked so a save never overwrites a newer pair
    //-- (the secretary retries a failed save with the same tokens, never refreshing again). The agents that use the
    //-- connector then read their config for the new token.
    async saveToken(caller: AgentCaller, connectorId: string, body: SaveConnectorTokenBody, tx: ITransaction) {
        this.requireKeeper(caller);
        const connector = await this.requireKept(caller.tenant.id, connectorId, tx);
        if (body.version !== connector.tokenVersion) throw Errors.TOKEN_VERSION_CONFLICT(`The token is at version ${connector.tokenVersion}`);
        if (!isSealed(body.secret) || (body.refresh && !isSealed(body.refresh)) || (body.client && !isSealed(body.client))) throw Errors.BAD_USER_INPUT("The tokens come sealed");
        const version = connector.tokenVersion + 1;
        const wasSignedIn = connector.signInState === SignInState.SIGNED_IN;
        //-- the orm merges nested objects key by key: clear the envelopes first so they are replaced whole
        await this.db.use(Connector, tx).updateById(connector.id, clearable<Connector>({ secret: null, ...(body.refresh && { refresh: null }), ...(body.client && { client: null }) }));
        await this.db.use(Connector, tx).updateById(
            connector.id,
            clearable<Connector>({
                secret: body.secret,
                ...(body.refresh && { refresh: body.refresh }),
                ...(body.client && { client: body.client }),
                tokenExpiresAt: body.expiresAt ?? null,
                tokenIssuedAt: body.issuedAt ?? null,
                ...(body.signedIn && { signedInAt: Date.now() }),
                tokenVersion: version,
                signInState: SignInState.SIGNED_IN,
            }),
        );
        await this.signal(tx, await this.holders(caller.tenant.id, connector, caller.agent.id, tx));
        if (!wasSignedIn) await this.signInChanged(caller.tenant.id, tx);
        return version;
    }

    //-- the secretary lost the sign-in (the refresh token refused or lost), or registered a client to sign in with
    async setSignInState(caller: AgentCaller, connectorId: string, body: ConnectorSignInStateBody, tx: ITransaction) {
        this.requireKeeper(caller);
        const connector = await this.requireKept(caller.tenant.id, connectorId, tx);
        if (body.state !== SignInState.NEEDS_SIGN_IN && body.state !== connector.signInState) throw Errors.BAD_USER_INPUT("The secretary only marks a sign-in as lost");
        if (body.client && !isSealed(body.client)) throw Errors.BAD_USER_INPUT("The client comes sealed");
        //-- read before the update (the row may be the one updated)
        const before = connector.signInState;
        if (body.client) await this.db.use(Connector, tx).updateById(connector.id, clearable<Connector>({ client: null }));
        await this.db.use(Connector, tx).updateById(connector.id, { signInState: body.state, ...(body.client && { client: body.client }) });
        if (body.state !== before) {
            await this.signal(tx, await this.holders(caller.tenant.id, connector, caller.agent.id, tx));
            await this.signInChanged(caller.tenant.id, tx);
        }
    }
}
