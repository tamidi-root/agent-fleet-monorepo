import local from "./local";
import staging from "./staging";
import production from "./production";

//-- Settings per environment live in local/staging/production.ts. Secrets are not committed: CI injects
//-- them from GitHub Actions secrets into staging.ts / production.ts at build (build-configs/inject-secrets.mjs).
//-- Locally, put them in apps/backend/.env.
export interface Config {
    LOG_LEVEL: "debug" | "info" | "warn" | "error";
    PORT: number;
    API_PUBLIC_URL: string;
    CONSOLE_WEB_URL: string;
    ADMIN_WEB_URL: string;

    //-- secrets (GitHub Actions secrets in CI, .env locally)
    DB_CONNECTION: string; //-- MongoDB on the VPS, database "agent-fleet"
}

export const env = process.env.NODE_ENV || "local";
const configObject = { local, staging, production }[env] ?? local;

export const config = { ...configObject, ...process.env } as unknown as Config;
