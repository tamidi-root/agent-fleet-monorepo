import { AbstractDbAdapter } from "@clairejs/orm";
import { AbstractHttpController, Controller, Get, PublicAccess, ResponseBuilder } from "@clairejs/server";

import { env } from "../config/config";

@Controller()
export class SystemController extends AbstractHttpController {
    constructor(protected readonly db: AbstractDbAdapter) {
        super(db);
    }

    @PublicAccess()
    @Get("/health")
    async health() {
        return ResponseBuilder.json({ service: "api", env, status: "ok" }).get();
    }

    //-- provider webhooks (slack, github, mail, ...) land under /hooks/*: verify, normalize to
    //-- `NormalizedEvent`, deliver to the agent
    @PublicAccess()
    @Get("/hooks/health")
    async hooksHealth() {
        return ResponseBuilder.json({ service: "hooks", status: "ok" }).get();
    }
}
