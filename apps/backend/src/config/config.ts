import { LogLevel } from "@clairejs/core";
import dotenv from "dotenv";

import local from "./local";
import staging from "./staging";
import production from "./production";

//-- Settings per environment live in local/staging/production.ts. Secrets are not committed: CI injects
//-- them from GitHub Actions secrets into staging.ts / production.ts at build (build-configs/inject-secrets.mjs).
//-- Locally, put them in apps/backend/.env.
if ((process.env.NODE_ENV || "local") === "local") {
    dotenv.config({ quiet: true });
}

export interface Config {
    LOG_LEVEL: LogLevel;
    PORT: number;
    API_PUBLIC_URL: string;
    CONSOLE_WEB_URL: string;
    ADMIN_WEB_URL: string;

    //-- sessions
    JWT_EXPIRATION_SECONDS: number;

    //-- Google sign-in: ID tokens from Google Identity Services, verified against Google's keys
    GOOGLE_CLIENT_ID: string;
    GOOGLE_JWKS_URL: string;

    //-- uploaded files: S3 (platform bucket, under assets/) behind static.<domain>; locally the ClaireJS file server
    FILE_SERVER_URL?: string;
    S3_BUCKET_NAME: string;
    S3_BUCKET_REGION: string;
    PRESIGNED_URL_EXPIRATION_S: number;
    CLOUD_FRONT_PUBLIC_DOMAIN: string;

    //-- seeded into SystemSetting.ADMIN_EMAIL by the first migration; afterwards the setting is the source of truth
    SEED_ADMIN_EMAIL: string;

    //-- secrets (GitHub Actions secrets in CI, .env locally)
    DB_CONNECTION: string; //-- MongoDB on the VPS, database "agent-fleet"
    JWT_SECRET?: string; //-- optional: without it, a secret generated once is kept in the database (SigningKeyService)
}

export const env = process.env.NODE_ENV || "local";
const configObject: Partial<Config> = { local, staging, production }[env] ?? local;

export const config = { ...configObject, ...process.env } as unknown as Config;
