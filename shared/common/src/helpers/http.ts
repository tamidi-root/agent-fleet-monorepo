import { type AbstractTokenManager, type RequestData, RefreshHttpClient } from "@clairejs/client";
import { type AbstractLogger, type AccessToken, Errors } from "@clairejs/core";
import axios, { AxiosHeaders } from "axios";

interface CachedResponse {
    value: unknown;
    expiration: number;
}

const maxAgeOf = (headers: unknown) => {
    const value = headers instanceof AxiosHeaders ? headers.get("cache-control") : undefined;
    const match = typeof value === "string" ? value.match(/max-age=(\d+)/) : null;
    return match ? Number(match[1]) : 0;
};

//-- Refreshes an expired access token once, then replays the request (as in myshop-v2).
//-- Console and admin sessions refresh on different paths.
//--
//-- GET responses are cached in memory for the `max-age` the API sends (Cache-Control: private, max-age=N),
//-- per session and company, and the whole cache is dropped after any write, so a change always shows up
//-- right away in this tab. The browser's own HTTP cache is bypassed (Cache-Control: no-cache on requests),
//-- otherwise it would keep serving a response from before the write.
export class BaseHttpClient extends RefreshHttpClient {
    public tokenExpiredCallback?: () => Promise<AccessToken | undefined>;

    private readonly transport = axios.create();
    private readonly responses = new Map<string, CachedResponse>();

    constructor(
        protected readonly apiServerUrl: string,
        protected readonly logger: AbstractLogger,
        protected readonly tokenManager: AbstractTokenManager,
        protected readonly refreshPath = "/session/refresh",
    ) {
        super(apiServerUrl, tokenManager, logger, 2, 1000);
    }

    clearCache() {
        this.responses.clear();
    }

    //-- a fresh access token now (the console's socket presents it at the handshake, where an expired one is refused)
    async renewAccessToken() {
        const next = await this.getNewAccessToken(await this.tokenManager.getAccessToken());
        if (next) await this.tokenManager.setAccessToken(next);
        return next;
    }

    protected async performRequest<T = unknown>(data: RequestData): Promise<T | undefined> {
        const isGet = data.method.toString().toUpperCase() === "GET";
        const url = await this.resolveUrl(data.url);

        const operation = async () => {
            const authHeader = data.options?.noAuthorization ? {} : await this.getAuthorizationHeader();
            const cacheKey = `${JSON.stringify(authHeader)} ${url}`;

            if (isGet && !data.options?.noCache) {
                const cached = this.responses.get(cacheKey);
                if (cached && cached.expiration > Date.now()) {
                    return structuredClone(cached.value) as T;
                }
            }

            const response = await this.transport.request<T>({
                method: data.method,
                url,
                data: data.body,
                headers: { ...data.headers, ...authHeader, "Cache-Control": "no-cache" },
                withCredentials: data.options?.withCredentials,
            });

            if (!isGet) {
                this.responses.clear();
            } else {
                const maxAge = maxAgeOf(response.headers);
                if (maxAge) {
                    this.responses.set(cacheKey, { value: structuredClone(response.data), expiration: Date.now() + maxAge * 1000 });
                }
            }

            return response.data;
        };

        try {
            return await this.retry(operation);
        } catch (err) {
            if (data.options?.noErrorHandling) {
                throw err;
            }
            const responseData = axios.isAxiosError(err) ? err.response?.data : undefined;
            return await this.errorHandler(operation, responseData || Errors.HTTP_REQUEST_ERROR());
        }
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
