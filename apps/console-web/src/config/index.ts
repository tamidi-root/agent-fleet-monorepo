import { GOOGLE_CLIENT_ID } from "common";

//-- Per-environment settings, picked by `vite build --mode <staging|production>`.
//-- INSTALL_URL serves fleet-host (install.sh / install.ps1); there is no local one, so development uses staging's.
const configs = {
    development: {
        API_URL: import.meta.env.VITE_API_URL || "http://localhost:4000",
        ADMIN_URL: "http://localhost:5174",
        INSTALL_URL: "https://get.staging.agents.tamidi.com",
    },
    staging: { API_URL: "https://api.staging.agents.tamidi.com", ADMIN_URL: "https://admin.staging.agents.tamidi.com", INSTALL_URL: "https://get.staging.agents.tamidi.com" },
    production: { API_URL: "https://api.agents.tamidi.com", ADMIN_URL: "https://admin.agents.tamidi.com", INSTALL_URL: "https://get.agents.tamidi.com" },
} as const;

type Mode = keyof typeof configs;

const mode = import.meta.env.MODE as Mode;

const chosen = configs[mode in configs ? mode : "development"];

//-- the live events' WebSocket: wss.<domain> next to api.<domain> (also when development points at staging), else the
//-- local backend's own port
const socketUrlOf = (apiUrl: string) => (/^https:\/\/api\./.test(apiUrl) ? apiUrl.replace(/^https:\/\/api\./, "wss://wss.") : apiUrl.replace(/^http/, "ws"));

export const config = { ...chosen, SOCKET_URL: import.meta.env.VITE_SOCKET_URL || socketUrlOf(chosen.API_URL), GOOGLE_CLIENT_ID };

//-- fleet-host talks to the production API unless told otherwise
export const isProduction = mode === "production";
