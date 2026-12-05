import { LogLevel } from "@clairejs/core";

import type { Config } from "./config";
import { GOOGLE_CLIENT_ID, GOOGLE_JWKS_URL, MISA_INVOICE_BASE_URL, SEED_ADMIN_EMAIL } from "./shared";

const config: Partial<Config> = {
    LOG_LEVEL: LogLevel.DEBUG,
    API_PUBLIC_URL: "https://api.staging.agents.tamidi.com",
    CONSOLE_WEB_URL: "https://staging.agents.tamidi.com",
    ADMIN_WEB_URL: "https://admin.staging.agents.tamidi.com",
    SOCKET_DOMAIN_URL: "https://wss.staging.agents.tamidi.com",
    JWT_EXPIRATION_SECONDS: 900,
    GOOGLE_CLIENT_ID,
    GOOGLE_JWKS_URL,
    SEED_ADMIN_EMAIL,
    S3_BUCKET_NAME: "staging-tamidi-agents",
    S3_BUCKET_REGION: "us-east-1",
    AGENT_QUEUE_PREFIX: "staging-af",
    RUNTIME_IMAGE: "ghcr.io/tamidi-root/agent-fleet-runtime:staging",
    PRESIGNED_URL_EXPIRATION_S: 900,
    CLOUD_FRONT_PUBLIC_DOMAIN: "https://static.staging.agents.tamidi.com",
    PAYMENT_SERVICE_URL: "https://api.staging.payment.tamidi.com",
    LITELLM_URL: "https://litellm.tamidi.com",
    VINCA_INVOICE_BASE_URL: "https://proxy.tamidi.com:9999/demows.vin-hoadon.com",
    MISA_INVOICE_BASE_URL,
};

export default config;
