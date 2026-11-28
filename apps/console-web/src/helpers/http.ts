import { AbstractTokenManager } from "@clairejs/client";
import { AbstractLogger, Register } from "@clairejs/core";

import { BaseHttpClient } from "common";

import { config } from "../config";
import { getSelectedTenant, setSelectedTenant } from "./preferences";

const SIGNED_OUT_ERRORS = ["SESSION_EXPIRED", "INVALID_TOKEN"];

@Register()
export class HttpClient extends BaseHttpClient {
    constructor(
        protected readonly logger: AbstractLogger,
        protected readonly tokenManager: AbstractTokenManager,
    ) {
        super(config.API_URL, logger, tokenManager);
    }

    //-- every call carries the selected company; the backend checks the membership
    protected async getAuthorizationHeader(): Promise<Record<string, string>> {
        const tenantId = getSelectedTenant();
        return { ...(await super.getAuthorizationHeader()), ...(tenantId && { "x-tenant-id": tenantId }) };
    }

    protected async errorHandler<T = unknown>(operation: () => Promise<T>, err: { name?: string }): Promise<T | undefined> {
        if (err?.name && SIGNED_OUT_ERRORS.includes(err.name)) {
            await this.tokenManager.setAccessToken();
            setSelectedTenant();
            if (window.location.pathname !== "/login") {
                window.location.href = "/login";
            }
            throw err;
        }

        if (err?.name === "ACCESS_DENIED" && getSelectedTenant()) {
            //-- no longer a member of the selected company: pick again
            setSelectedTenant();
            window.location.href = "/login";
            throw err;
        }

        return await super.errorHandler(operation, err);
    }
}
