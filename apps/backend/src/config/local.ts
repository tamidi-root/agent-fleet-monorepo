import type { Config } from "./config";

const config: Partial<Config> = {
    LOG_LEVEL: "debug",
    PORT: 4000,
    API_PUBLIC_URL: "http://localhost:4000",
    CONSOLE_WEB_URL: "http://localhost:5173",
    ADMIN_WEB_URL: "http://localhost:5174",
};

export default config;
