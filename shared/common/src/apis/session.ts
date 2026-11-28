import { AbstractHttpClient, AbstractTokenManager } from "@clairejs/client";
import { Register } from "@clairejs/core";

import {
    CreateAdminSessionBody,
    CreateAdminSessionResponse,
    CreateSessionBody,
    CreateSessionResponse,
    GetAdminSessionResponse,
} from "../dtos/session";

@Register()
export class SessionApi {
    constructor(
        private readonly http: AbstractHttpClient,
        private readonly tokenManager: AbstractTokenManager,
    ) {}

    async createSession(body: CreateSessionBody) {
        const result = await this.http.post<CreateSessionResponse>("/session", body, {}, { noAuthorization: true });

        if (result?.accessToken) {
            await this.tokenManager.setAccessToken(result.accessToken);
        }

        return result;
    }

    async hasSession() {
        return !!(await this.tokenManager.getAccessToken());
    }

    async logout() {
        await this.tokenManager.setAccessToken();
    }
}

@Register()
export class AdminSessionApi {
    constructor(
        private readonly http: AbstractHttpClient,
        private readonly tokenManager: AbstractTokenManager,
    ) {}

    async createSession(body: CreateAdminSessionBody) {
        const result = await this.http.post<CreateAdminSessionResponse>("/admin/session", body, {}, { noAuthorization: true });

        if (result?.accessToken) {
            await this.tokenManager.setAccessToken(result.accessToken);
        }

        return result;
    }

    async getSession() {
        return await this.http.get<GetAdminSessionResponse>("/admin/session", {}, { noCache: true });
    }

    async hasSession() {
        return !!(await this.tokenManager.getAccessToken());
    }

    async logout() {
        await this.tokenManager.setAccessToken();
    }
}
