import { AbstractDbAdapter } from "@clairejs/orm";
import {
    AbstractHttpController,
    ApiResponse,
    Body,
    Controller,
    Get,
    type HttpRequest,
    Post,
    PublicAccess,
    Raw,
    ResponseBuilder,
} from "@clairejs/server";

import {
    CreateAdminSessionBody,
    CreateAdminSessionResponse,
    CreateSessionResponse,
    GetAdminSessionResponse,
    RefreshSessionBody,
} from "common";

import { GoogleTokenVerifier } from "../../services/identity/google-token-verifier";
import { SessionScope, SessionService } from "../../services/session-service";
import { SystemSettingService } from "../../services/system-setting-service";
import { Errors } from "../../utils/errors";
import { AdminRequired } from "../security/admin-auth";

//-- Platform admin sign-in, separate from the console: the Google account must be SystemSetting.ADMIN_EMAIL.
//-- No User, identity or company is created; the admin session is signed for its own audience.
@Controller({ mount: "/admin" })
export class AdminSessionController extends AbstractHttpController {
    constructor(
        protected readonly db: AbstractDbAdapter,
        private readonly googleTokenVerifier: GoogleTokenVerifier,
        private readonly sessionService: SessionService,
        private readonly systemSettingService: SystemSettingService,
    ) {
        super(db);
    }

    @PublicAccess()
    @Post("/session")
    @ApiResponse(CreateAdminSessionResponse)
    async createSession(@Body() body: CreateAdminSessionBody) {
        const { email } = await this.googleTokenVerifier.verify(body.idToken);

        const response: CreateAdminSessionResponse = (await this.systemSettingService.isAdminEmail(email))
            ? { email, accessToken: await this.sessionService.generateAdminToken(email) }
            : { email, notAdmin: true };

        return ResponseBuilder.json(response).get();
    }

    @PublicAccess()
    @Post("/session/refresh")
    @ApiResponse(CreateSessionResponse)
    async refreshSession(@Body() body: RefreshSessionBody) {
        const { email } = await this.sessionService.decodeRefreshToken(body.refreshToken, SessionScope.ADMIN);

        if (!email || !(await this.systemSettingService.isAdminEmail(email))) {
            throw Errors.SESSION_EXPIRED();
        }

        const response: CreateSessionResponse = { accessToken: await this.sessionService.generateAdminToken(email) };
        return ResponseBuilder.json(response).get();
    }

    @AdminRequired()
    @Get("/session")
    @ApiResponse(GetAdminSessionResponse)
    async getSession(@Raw() req: HttpRequest) {
        const { email } = this.sessionService.getAdminFromRequest(req);
        const response: GetAdminSessionResponse = { email: email! };
        return ResponseBuilder.json(response).get();
    }
}
