import { LogLevel } from "@clairejs/core";

import type { Config } from "./config";
import { GOOGLE_CLIENT_ID, GOOGLE_JWKS_URL, SEED_ADMIN_EMAIL } from "./shared";

const config: Partial<Config> = {
    LOG_LEVEL: LogLevel.DEBUG,
    API_PUBLIC_URL: "https://api.staging.agents.tamidi.com",
    CONSOLE_WEB_URL: "https://staging.agents.tamidi.com",
    ADMIN_WEB_URL: "https://admin.staging.agents.tamidi.com",
    JWT_EXPIRATION_SECONDS: 900,
    GOOGLE_CLIENT_ID,
    GOOGLE_JWKS_URL,
    SEED_ADMIN_EMAIL,
};

export default config;
