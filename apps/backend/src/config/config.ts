import local from "./local";
import staging from "./staging";
import production from "./production";
import secrets from "./secrets.generated";

//-- Non-secret settings per environment live in local/staging/production.ts; secrets come from GitHub
//-- Actions secrets, baked in at build time (secrets.generated.ts), or from Secrets Manager (SECRET_ARN).
export interface Config {
    LOG_LEVEL: "debug" | "info" | "warn" | "error";
    PORT: number;
    API_PUBLIC_URL: string;
    CONSOLE_WEB_URL: string;
    ADMIN_WEB_URL: string;

    //-- from the cdk repo (Lambda environment)
    SECRET_ARN?: string; //-- Secrets Manager JSON with runtime secrets (VPS database URL, ...)
}

export const env = process.env.NODE_ENV || "local";
const configObject = { local, staging, production }[env] ?? local;

export const config = { ...configObject, ...secrets, ...process.env } as unknown as Config;
