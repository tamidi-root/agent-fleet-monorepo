import { type AccessToken, Register } from "@clairejs/core";
import { AbstractService, type HttpRequest, type IPrincipal } from "@clairejs/server";
import { AbstractDbAdapter } from "@clairejs/orm";

import type { User } from "common";

import { config } from "../config/config";
import { decodeJwt, encodeJwt } from "../helpers/jwt";
import { SigningKeyService } from "./signing-key-service";
import { Errors } from "../utils/errors";

//-- Console sessions (tenant users), platform admin sessions and computer sessions (fleet-host) are signed for
//-- different audiences, so no token is accepted where another belongs.
export enum SessionScope {
    CONSOLE = "agent-fleet-console",
    ADMIN = "agent-fleet-admin",
    HOST = "agent-fleet-host",
    //-- one agent on a computer: issued to fleet-host for that agent (memory API)
    AGENT = "agent-fleet-agent",
}

//-- computer sessions are short and never refreshed: fleet-host signs in again with its key
export const HOST_TOKEN_SECONDS = 15 * 60;
export const AGENT_TOKEN_SECONDS = 15 * 60;

export type TokenPayload = IPrincipal & {
    id: string;
    scope: SessionScope;
    email?: string;
    //-- HOST / AGENT: the computer's company, read from the computer record at sign-in
    tenantId?: string;
    //-- AGENT: the computer the agent runs on
    computerId?: string;
    refresh?: true;
};

@Register()
export class SessionService extends AbstractService {
    constructor(
        protected readonly db: AbstractDbAdapter,
        private readonly signingKeys: SigningKeyService,
    ) {
        super(db);
    }

    getPrincipalFromRequest(req: HttpRequest) {
        const auth = req.getAuthInfo() as TokenPayload | undefined;

        if (!auth) {
            throw Errors.ACCESS_DENIED();
        }

        return auth;
    }

    //-- a signed-in console user
    getUserFromRequest(req: HttpRequest) {
        const auth = this.getPrincipalFromRequest(req);

        if (auth.scope !== SessionScope.CONSOLE) {
            throw Errors.ACCESS_DENIED();
        }

        return auth;
    }

    //-- the signed-in platform admin
    getAdminFromRequest(req: HttpRequest) {
        const auth = this.getPrincipalFromRequest(req);

        if (auth.scope !== SessionScope.ADMIN || !auth.email) {
            throw Errors.NOT_ADMIN();
        }

        return auth;
    }

    //-- a signed-in computer (fleet-host)
    getHostFromRequest(req: HttpRequest) {
        const auth = this.getPrincipalFromRequest(req);

        if (auth.scope !== SessionScope.HOST || !auth.tenantId) {
            throw Errors.ACCESS_DENIED();
        }

        return { computerId: auth.id, tenantId: auth.tenantId };
    }

    //-- one agent on a computer (the memory API)
    getAgentFromRequest(req: HttpRequest) {
        const auth = this.getPrincipalFromRequest(req);

        if (auth.scope !== SessionScope.AGENT || !auth.tenantId || !auth.computerId) {
            throw Errors.ACCESS_DENIED();
        }

        return { agentId: auth.id, tenantId: auth.tenantId, computerId: auth.computerId };
    }

    async generateAgentToken(agent: { id: string; tenantId: string; computerId: string }) {
        const secret = await this.signingKeys.getSecret();
        const payload: TokenPayload = { principalId: `agent:${agent.id}`, id: agent.id, tenantId: agent.tenantId, computerId: agent.computerId, scope: SessionScope.AGENT };
        return {
            token: encodeJwt(payload, secret, SessionScope.AGENT, AGENT_TOKEN_SECONDS),
            expiresAt: Date.now() + AGENT_TOKEN_SECONDS * 1000,
        };
    }

    async generateHostToken(computer: { id: string; tenantId: string }) {
        const secret = await this.signingKeys.getSecret();
        const payload: TokenPayload = { principalId: `computer:${computer.id}`, id: computer.id, tenantId: computer.tenantId, scope: SessionScope.HOST };
        return {
            token: encodeJwt(payload, secret, SessionScope.HOST, HOST_TOKEN_SECONDS),
            expiresAt: Date.now() + HOST_TOKEN_SECONDS * 1000,
        };
    }

    async generateConsoleToken(user: Pick<User, "id" | "userId" | "email">) {
        return await this.generate({ principalId: user.userId, id: user.id, email: user.email, scope: SessionScope.CONSOLE });
    }

    async generateAdminToken(email: string) {
        return await this.generate({ principalId: `admin:${email}`, id: email, email, scope: SessionScope.ADMIN });
    }

    async decodeAccessToken(token: string) {
        const jwt = token.split(" ")[1] || token;
        const payload = await this.decode(jwt);

        if (!payload.principalId || !payload.id || payload.refresh) {
            throw Errors.INVALID_TOKEN();
        }

        return payload;
    }

    async decodeRefreshToken(token: string, scope: SessionScope) {
        const secret = await this.signingKeys.getSecret();
        let payload: TokenPayload;

        try {
            payload = decodeJwt(token, secret, scope) as TokenPayload;
        } catch {
            throw Errors.SESSION_EXPIRED();
        }

        if (!payload.principalId || !payload.id || !payload.refresh || payload.scope !== scope) {
            throw Errors.SESSION_EXPIRED();
        }

        return payload;
    }

    private async generate(payload: TokenPayload): Promise<AccessToken> {
        const secret = await this.signingKeys.getSecret();
        return {
            token: encodeJwt(payload, secret, payload.scope, config.JWT_EXPIRATION_SECONDS),
            refreshToken: encodeJwt({ ...payload, refresh: true }, secret, payload.scope),
            expiration: Date.now() + config.JWT_EXPIRATION_SECONDS * 1000,
        } as AccessToken;
    }

    private async decode(jwt: string): Promise<TokenPayload> {
        const secret = await this.signingKeys.getSecret();
        for (const scope of [SessionScope.CONSOLE, SessionScope.ADMIN, SessionScope.HOST, SessionScope.AGENT]) {
            try {
                return decodeJwt(jwt, secret, scope) as TokenPayload;
            } catch (err) {
                if (err?.name === "TokenExpiredError") {
                    throw Errors.TOKEN_EXPIRED();
                }
            }
        }

        throw Errors.INVALID_TOKEN();
    }
}
