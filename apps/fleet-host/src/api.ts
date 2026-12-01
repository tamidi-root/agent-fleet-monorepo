import { HOST_REMOVED_ACK_MESSAGE, HOST_SESSION_MESSAGE } from "common/host-protocol";

import type { PlatformAgent, TenantKeyPin } from "./agent-keys.js";
import type { Facts } from "./facts.js";
import { signMessage } from "./keys.js";
import { VERSION } from "./version.js";

//-- An error from the platform: { name, message } with the HTTP status.
export class ApiError extends Error {
    constructor(
        readonly status: number,
        readonly errorName: string,
        message: string,
    ) {
        super(message);
    }
}

//-- network failures and 5xx are worth retrying; 4xx are answers
export const isRetryable = (error: unknown) => !(error instanceof ApiError) || error.status >= 500 || error.status === 429;

const TIMEOUT_MS = 15_000;

//-- The machine-facing API (/host/*). No user sessions: the registration token once, then the computer key.
export class HostApi {
    constructor(
        readonly baseUrl: string,
        private readonly fetchFn: typeof fetch = fetch,
    ) {}

    private async post<T>(path: string, body: unknown, accessToken?: string): Promise<T> {
        const response = await this.fetchFn(`${this.baseUrl.replace(/\/+$/, "")}${path}`, {
            method: "POST",
            headers: {
                "content-type": "application/json",
                "user-agent": `fleet-host/${VERSION}`,
                ...(accessToken && { authorization: `Bearer ${accessToken}` }),
            },
            body: JSON.stringify(body ?? {}),
            signal: AbortSignal.timeout(TIMEOUT_MS),
        });

        const text = await response.text();
        let data: unknown;
        try {
            data = text ? JSON.parse(text) : undefined;
        } catch {
            data = undefined;
        }

        if (!response.ok) {
            const error = (data ?? {}) as { name?: string; message?: string };
            throw new ApiError(response.status, error.name || `HTTP_${response.status}`, error.message || text || response.statusText);
        }
        return data as T;
    }

    preview(token: string) {
        return this.post<{ name: string; expiresAt: number; tenantKey?: TenantKeyPin }>("/host/register/preview", { token });
    }

    register(token: string, publicKey: string, facts: Facts) {
        return this.post<{ computerId: string; name: string }>("/host/register", { token, publicKey, version: VERSION, ...facts });
    }

    signIn(computerId: string, privateKeyPem: string, now = Date.now()) {
        const signature = signMessage(privateKeyPem, HOST_SESSION_MESSAGE(computerId, now));
        return this.post<{ removed: boolean; accessToken?: string; expiresAt?: number; tenantKey?: TenantKeyPin }>("/host/session", { computerId, ts: now, signature, version: VERSION });
    }

    heartbeat(accessToken: string, metrics: { cpuPct?: number; ramPct?: number; diskUsedGb?: number }) {
        return this.post<{ removed: boolean; agents?: PlatformAgent[]; runtimeImage?: string }>("/host/heartbeat", { version: VERSION, ...metrics }, accessToken);
    }

    //-- a session for one agent on this computer, handed to that agent's runtime through its key socket only
    agentSession(accessToken: string, agentId: string) {
        return this.post<{ token: string; expiresAt: number }>(`/host/agents/${agentId}/session`, {}, accessToken);
    }

    //-- the public halves of the key made for the agent this computer runs
    submitAgentKey(accessToken: string, body: { agentId: string; encryptionPublicKey: string; signingPublicKey: string }) {
        return this.post<{ keyId: string; status: string }>("/host/agent-key", body, accessToken);
    }

    acknowledgeRemoval(computerId: string, privateKeyPem: string, now = Date.now()) {
        const signature = signMessage(privateKeyPem, HOST_REMOVED_ACK_MESSAGE(computerId, now));
        return this.post<{ ok: boolean }>("/host/removed-ack", { computerId, ts: now, signature });
    }

    unregister(accessToken: string) {
        return this.post<{ ok: boolean }>("/host/unregister", {}, accessToken);
    }
}
