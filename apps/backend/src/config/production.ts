import { LogLevel } from "@clairejs/core";

import type { Config } from "./config";
import { GOOGLE_CLIENT_ID, GOOGLE_JWKS_URL, SEED_ADMIN_EMAIL } from "./shared";

const config: Partial<Config> = {
    LOG_LEVEL: LogLevel.INFO,
    API_PUBLIC_URL: "https://api.agents.tamidi.com",
    CONSOLE_WEB_URL: "https://agents.tamidi.com",
    ADMIN_WEB_URL: "https://admin.agents.tamidi.com",
    JWT_EXPIRATION_SECONDS: 900,
    GOOGLE_CLIENT_ID,
    GOOGLE_JWKS_URL,
    SEED_ADMIN_EMAIL,
    S3_BUCKET_NAME: "production-tamidi-agents",
    S3_BUCKET_REGION: "us-east-1",
    PRESIGNED_URL_EXPIRATION_S: 900,
    CLOUD_FRONT_PUBLIC_DOMAIN: "https://static.agents.tamidi.com",
};

export default config;
