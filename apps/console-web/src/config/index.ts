import { GOOGLE_CLIENT_ID } from "common";

//-- Per-environment settings, picked by `vite build --mode <staging|production>`.
const configs = {
    development: { API_URL: import.meta.env.VITE_API_URL || "http://localhost:4000", ADMIN_URL: "http://localhost:5174" },
    staging: { API_URL: "https://api.staging.agents.tamidi.com", ADMIN_URL: "https://admin.staging.agents.tamidi.com" },
    production: { API_URL: "https://api.agents.tamidi.com", ADMIN_URL: "https://admin.agents.tamidi.com" },
} as const;

type Mode = keyof typeof configs;

const mode = import.meta.env.MODE as Mode;

export const config = { ...configs[mode in configs ? mode : "development"], GOOGLE_CLIENT_ID };
