import { AbstractDbAdapter, PropagationMode, Transactional } from "@clairejs/orm";
import { AbstractHttpController, ApiResponse, Body, Controller, Post, PublicAccess, ResponseBuilder } from "@clairejs/server";

import { CreateSessionBody, CreateSessionResponse, IdentityProvider, RefreshSessionBody, User } from "common";

import { AbstractIdentityService, AuthMethod } from "../services/identity/abstract-identity-service";
import { SessionScope, SessionService } from "../services/session-service";
import { UserService } from "../services/user-service";
import { Errors } from "../utils/errors";

//-- Console sign-in: a Google ID token in, a console session out. Any Google account can sign in;
//-- what it can open depends on its company memberships.
@Controller()
export class SessionController extends AbstractHttpController {
    constructor(
        protected readonly db: AbstractDbAdapter,
        private readonly idService: AbstractIdentityService,
        private readonly sessionService: SessionService,
        private readonly userService: UserService,
    ) {
        super(db);
    }

    @PublicAccess()
    @Post("/session")
    @Transactional(PropagationMode.CREATE_NEW)
    @ApiResponse(CreateSessionResponse)
    async createSession(@Body() body: CreateSessionBody) {
        if (body.provider !== IdentityProvider.GOOGLE || !body.data[0]) {
            throw Errors.INVALID_CREDENTIALS();
        }

        const { identity, authenticated } = await this.idService.getIdentityFromCredentials({
            method: AuthMethod.OIDC,
            provider: body.provider,
            idToken: body.data[0],
        });

        if (!identity || !authenticated) {
            throw Errors.INVALID_CREDENTIALS();
        }

        const tx = await this.getCurrentTransaction();
        const user = await this.userService.upsertFromIdentity(identity, tx);

        if (user.disabled === true) {
            throw Errors.ACCESS_DENIED("This account is disabled");
        }

        const response: CreateSessionResponse = { accessToken: await this.sessionService.generateConsoleToken(user) };
        return ResponseBuilder.json(response).get();
    }

    @PublicAccess()
    @Post("/session/refresh")
    @ApiResponse(CreateSessionResponse)
    async refreshSession(@Body() body: RefreshSessionBody) {
        const refreshToken = await this.sessionService.decodeRefreshToken(body.refreshToken, SessionScope.CONSOLE);
        const user = await this.db.use(User).getById(refreshToken.id, { projection: ["id", "userId", "email", "disabled"] });

        if (!user || user.disabled === true) {
            throw Errors.SESSION_EXPIRED();
        }

        const response: CreateSessionResponse = { accessToken: await this.sessionService.generateConsoleToken(user) };
        return ResponseBuilder.json(response).get();
    }
}
