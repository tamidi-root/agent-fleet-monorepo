import { type AbstractStorage, type AbstractTokenManager, RefreshHttpClient } from "@clairejs/client";
import type { AbstractLogger, AccessToken } from "@clairejs/core";

class CacheMemoryStorage implements AbstractStorage {
    private cache: Record<string, { value: unknown; expiredAt: number }> = {};

    getItem<T>(key: string): Promise<T | undefined> {
        const item = this.cache[key];

        if (!item) {
            return Promise.resolve(undefined);
        }

        if (item.expiredAt < Date.now()) {
            delete this.cache[key];
            return Promise.resolve(undefined);
        }

        return Promise.resolve(item.value as T);
    }

    setItem<T>(key: string, value: T, expirationSeconds?: number): Promise<void> {
        const expiredAt = expirationSeconds ? Date.now() + expirationSeconds * 1000 : Infinity;
        this.cache[key] = { value, expiredAt };
        return Promise.resolve();
    }

    deleteItem(key: string): Promise<void> {
        delete this.cache[key];
        return Promise.resolve();
    }
}

//-- Refreshes an expired access token once, then replays the request (as in myshop-v2).
//-- Console and admin sessions refresh on different paths.
export class BaseHttpClient extends RefreshHttpClient {
    public tokenExpiredCallback?: () => Promise<AccessToken | undefined>;

    constructor(
        protected readonly apiServerUrl: string,
        protected readonly logger: AbstractLogger,
        protected readonly tokenManager: AbstractTokenManager,
        protected readonly refreshPath = "/session/refresh",
    ) {
        super(apiServerUrl, tokenManager, logger, 2, 1000, new CacheMemoryStorage());
    }

    protected async getNewAccessToken(accessToken?: AccessToken): Promise<AccessToken | undefined> {
        if (accessToken?.refreshToken) {
            const result = await this.post<{ accessToken?: AccessToken }>(
                this.refreshPath,
                { refreshToken: accessToken.refreshToken },
                {},
                { noAuthorization: true, noErrorHandling: true },
            ).catch(() => undefined);

            if (result?.accessToken) {
                return result.accessToken;
            }
        }

        return await this.tokenExpiredCallback?.();
    }
}
