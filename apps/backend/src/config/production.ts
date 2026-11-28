import type { Config } from "./config";

const config: Partial<Config> = {
    LOG_LEVEL: "info",
    API_PUBLIC_URL: "https://api.agents.tamidi.com",
    CONSOLE_WEB_URL: "https://agents.tamidi.com",
    ADMIN_WEB_URL: "https://admin.agents.tamidi.com",
};

export default config;
