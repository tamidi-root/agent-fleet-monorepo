import { AbstractTokenManager } from "@clairejs/client";
import { AbstractLogger, Register } from "@clairejs/core";

import { BaseHttpClient } from "common";

import { config } from "../config";

const SIGNED_OUT_ERRORS = ["SESSION_EXPIRED", "INVALID_TOKEN", "NOT_ADMIN", "ACCESS_DENIED"];

//-- Admin sessions refresh on their own path and never carry a company.
@Register()
export class HttpClient extends BaseHttpClient {
    constructor(
        protected readonly logger: AbstractLogger,
        protected readonly tokenManager: AbstractTokenManager,
    ) {
        super(config.API_URL, logger, tokenManager, "/admin/session/refresh");
    }

    protected async errorHandler<T = unknown>(operation: () => Promise<T>, err: { name?: string }): Promise<T | undefined> {
        if (err?.name && SIGNED_OUT_ERRORS.includes(err.name)) {
            await this.tokenManager.setAccessToken();
            if (window.location.pathname !== "/login") {
                window.location.href = "/login";
            }
            throw err;
        }

        return await super.errorHandler(operation, err);
    }
}
