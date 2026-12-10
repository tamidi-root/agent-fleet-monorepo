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

    //-- Redis: the console's sockets everywhere (a secret on AWS: the owner's own server), and locally also the job
    //-- scheduler and the agent inboxes. Every key is under REDIS_NAMESPACE (default agent-fleet:<env>), see
    //-- helpers/redis-namespace.ts.
    REDIS_SERVER?: string;
    REDIS_NAMESPACE?: string;
    //-- e2e only: how often the task sweep runs (default every 10 minutes)
    TASK_SWEEP_CRON?: string;
    //-- the WebSocket API's management endpoint (its custom domain), where the backend sends to a connection
    SOCKET_DOMAIN_URL?: string;

    //-- scheduled jobs (as in myshop-v2): locally a scheduler coordinated through Redis; on AWS, EventBridge
    //-- Scheduler. The cdk repo sets the three AWS values as environment variables of the API Lambda.
    API_LAMBDA_FUNCTION_ARN?: string;
    SCHEDULER_LAMBDA_FUNCTION_ROLE_ARN?: string;
    JOB_NAMESPACE?: string;

    //-- Google sign-in: ID tokens from Google Identity Services, verified against Google's keys
    GOOGLE_CLIENT_ID: string;
    GOOGLE_JWKS_URL: string;

    //-- uploaded files: S3 (platform bucket, under assets/) behind static.<domain>; locally the ClaireJS file server
    FILE_SERVER_URL?: string;
    S3_BUCKET_NAME: string;
    S3_BUCKET_REGION: string;
    PRESIGNED_URL_EXPIRATION_S: number;
    CLOUD_FRONT_PUBLIC_DOMAIN: string;

    //-- agent memory (design/memory-settings-plan.md): the cdk MemoryStack sets these as environment variables of
    //-- the API Lambda. Without the bucket, platform storage is saved unchecked (local); without the broker role and
    //-- template, tenants can't connect their own AWS storage.
    MEMORY_BUCKET_NAME?: string;
    MEMORY_BUCKET_REGION?: string;
    MEMORY_PLATFORM_ROLE_ARN?: string; //-- assumed with tenant-id / agent-id session tags for platform storage
    MEMORY_BROKER_ROLE_ARN?: string; //-- the role tenants' trust policies allow (with their ExternalId)
    MEMORY_CONNECT_TOPIC_ARN?: string; //-- SNS topic the quick-create stack reports to
    MEMORY_CONNECT_TEMPLATE_URL?: string; //-- public S3 URL of the quick-create template
    //-- local only: platform storage on an S3-compatible server (MinIO) with static keys instead of the platform role
    MEMORY_S3_ENDPOINT?: string;
    MEMORY_S3_ACCESS_KEY?: string;
    MEMORY_S3_SECRET_KEY?: string;

    //-- agent inboxes (design/agent-runtime-design.md §2): one SQS FIFO queue (+ DLQ) per agent, named
    //-- <AGENT_QUEUE_PREFIX>-<agentId>.fifo, created when first used. Locally and in e2e, ElasticMQ at SQS_ENDPOINT.
    AGENT_QUEUE_PREFIX: string;
    QUEUE_DRIVER?: "sqs" | "redis"; //-- sqs (default) on AWS; redis locally and in e2e
    SQS_ENDPOINT?: string;
    SQS_REGION?: string; //-- defaults to the Lambda's AWS_REGION

    //-- seeded into SystemSetting.ADMIN_EMAIL by the first migration; afterwards the setting is the source of truth
    SEED_ADMIN_EMAIL: string;

    //-- billing (as in myshop v2): the Tamidi payment service links the receiving bank account with SePay and
    //-- confirms transfers by webhook; VAT e-invoices go through VIN-CA (via the Vietnam relay) or MISA
    PAYMENT_SERVICE_URL: string;
    //-- platform tokens (docs/platform-tokens-billing-plan.md): the platform's LiteLLM, managed with its master key.
    //-- Staging and production: the GitHub variable LITELLM_URL; without it Platform tokens can't be added
    LITELLM_URL?: string;
    VINCA_INVOICE_BASE_URL?: string;
    MISA_INVOICE_BASE_URL?: string;

    //-- secrets (GitHub Actions secrets in CI, .env locally)
    DB_CONNECTION: string; //-- MongoDB on the VPS, database "agent-fleet"
    JWT_SECRET?: string; //-- optional: without it, a secret generated once is kept in the database (SigningKeyService)
    //-- optional: without them the Billing tab says what's missing and its actions are off
    //-- the agent runtime image computers run (fleet-host pulls this tag and follows it); unset locally, where
    //-- fleet-host runs its own build (fleet-runtime:local)
    RUNTIME_IMAGE?: string;
    PAYMENT_SERVICE_KEY?: string; //-- "pk_<id>.<secret>", issued by the payment service for this app and environment
    PAYMENT_SERVICE_WEBHOOK_SECRET?: string; //-- "whsec_…", signs the payment service's callbacks
    LITELLM_MASTER_KEY?: string; //-- the platform LiteLLM's master key; without it Platform tokens can't be added
    SECRET_ENCRYPTION_KEY?: string; //-- 32 bytes, base64: encrypts the stored e-invoice password
    VN_PROXY_TOKEN?: string; //-- the Vietnam relay in front of VIN-CA
    MISA_CLIENT_ID?: string; //-- MISA integrator credential; MISA stays unavailable without it
    MISA_CLIENT_SECRET?: string;
    //-- our Google OAuth client's secret (the Google Chat read connector), given only to the secretary that signs in
    GOOGLE_CHAT_CLIENT_SECRET?: string;
}

export const env = process.env.NODE_ENV || "local";
const configObject: Partial<Config> = { local, staging, production }[env] ?? local;

export const config = { ...configObject, ...process.env } as unknown as Config;
