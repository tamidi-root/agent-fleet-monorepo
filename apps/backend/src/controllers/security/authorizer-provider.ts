import { Register } from "@clairejs/core";
import { AbstractDbAdapter } from "@clairejs/orm";
import { type HttpRequest, AbstractPrincipalResolver, AbstractRbacAuthorizer } from "@clairejs/server";

import { User } from "common";

import { TtlCache } from "../../helpers/ttl-cache";
import { AbstractIdentityService } from "../../services/identity/abstract-identity-service";
import { SessionScope, SessionService, type TokenPayload } from "../../services/session-service";
import { SystemSettingService } from "../../services/system-setting-service";

@Register()
export class PrincipalResolver extends AbstractPrincipalResolver<TokenPayload> {
    //-- whether a user may sign in (exists, not disabled), re-checked at most every 30s per user
    private readonly activeUsers = new TtlCache<boolean>(30_000);

    constructor(
        private readonly sessionService: SessionService,
        private readonly systemSettingService: SystemSettingService,
        private readonly db: AbstractDbAdapter,
    ) {
        super();
    }

    async resolvePrincipal(req: HttpRequest) {
        //-- a browser's WebSocket can't send headers: the console's socket gives its token in the URL (?token=)
        const token = req.headers["authorization"] ?? req.getQuery<{ token?: string }>()?.token;

        if (!token || typeof token !== "string") {
            return;
        }

        const principal = await this.sessionService.decodeAccessToken(token);

        //-- a computer, or one agent on it: checked by each /host and /agent-runtime endpoint
        if (principal.scope === SessionScope.HOST || principal.scope === SessionScope.AGENT) {
            return principal;
        }

        if (principal.scope === SessionScope.ADMIN) {
            //-- the admin session ends as soon as ADMIN_EMAIL changes
            return (await this.systemSettingService.isAdminEmail(principal.email)) ? principal : undefined;
        }

        const active = await this.activeUsers.get(principal.id, async () => {
            const user = await this.db.use(User).getById(principal.id, { projection: ["disabled"] });
            return !!user && user.disabled !== true;
        });

        if (!active) {
            return;
        }

        return principal;
    }
}

@Register()
export class RequestAuthorizer extends AbstractRbacAuthorizer {
    constructor(
        private readonly idService: AbstractIdentityService,
        private readonly sessionService: SessionService,
    ) {
        super();
    }

    async getPermissionDetail(principal: string, endpoint: string) {
        return await this.idService.getPermissionDetail(principal, endpoint);
    }

    async getUserFromRequest(req: HttpRequest) {
        return this.sessionService.getPrincipalFromRequest(req);
    }
}
