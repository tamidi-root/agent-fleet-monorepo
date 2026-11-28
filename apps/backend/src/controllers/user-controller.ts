import { AbstractDbAdapter } from "@clairejs/orm";
import { AbstractHttpController, ApiResponse, Body, Controller, Get, type HttpRequest, Put, Raw, ResponseBuilder } from "@clairejs/server";

import { GetCurrentUserResponse, UpdateCurrentUserBody, User, UserInfo } from "common";

import { SessionService } from "../services/session-service";
import { TenantService } from "../services/tenant-service";
import { Errors } from "../utils/errors";

const USER_INFO_FIELDS = ["id", "email", "displayName", "avatar", "selectedLocale"] as const;

@Controller()
export class UserController extends AbstractHttpController {
    constructor(
        protected readonly db: AbstractDbAdapter,
        private readonly sessionService: SessionService,
        private readonly tenantService: TenantService,
    ) {
        super(db);
    }

    //-- who is signed in, and the companies they can open (the company picker after sign-in)
    @Get("/user/current")
    @ApiResponse(GetCurrentUserResponse)
    async getCurrentUser(@Raw() req: HttpRequest) {
        const { id } = this.sessionService.getUserFromRequest(req);
        const user = await this.db.use(User).getById(id, { projection: [...USER_INFO_FIELDS] });

        if (!user) {
            throw Errors.NOT_FOUND("User not found");
        }

        const response: GetCurrentUserResponse = { user, companies: await this.tenantService.listCompanies(id) };
        return ResponseBuilder.json(response).get();
    }

    @Put("/user/current")
    @ApiResponse(UserInfo)
    async updateCurrentUser(@Raw() req: HttpRequest, @Body() body: UpdateCurrentUserBody) {
        const { id } = this.sessionService.getUserFromRequest(req);
        await this.db.use(User).updateById(id, { selectedLocale: body.selectedLocale });
        const user = await this.db.use(User).getById(id, { projection: [...USER_INFO_FIELDS] });
        return ResponseBuilder.json(user).get();
    }
}
