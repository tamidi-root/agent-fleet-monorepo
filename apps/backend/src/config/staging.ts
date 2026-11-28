import type { Config } from "./config";

const config: Partial<Config> = {
    LOG_LEVEL: "debug",
    API_PUBLIC_URL: "https://api.staging.agents.tamidi.com",
    CONSOLE_WEB_URL: "https://staging.agents.tamidi.com",
    ADMIN_WEB_URL: "https://admin.staging.agents.tamidi.com",
};

export default config;
