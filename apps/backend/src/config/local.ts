import { LogLevel } from "@clairejs/core";

import type { Config } from "./config";
import { GOOGLE_CLIENT_ID, GOOGLE_JWKS_URL, MISA_INVOICE_BASE_URL, SEED_ADMIN_EMAIL } from "./shared";

const config: Partial<Config> = {
    LOG_LEVEL: LogLevel.DEBUG,
    PORT: 4000,
    API_PUBLIC_URL: "http://localhost:4000",
    CONSOLE_WEB_URL: "http://localhost:5173",
    ADMIN_WEB_URL: "http://localhost:5174",
    JWT_EXPIRATION_SECONDS: 3600,
    REDIS_SERVER: "redis://localhost:6379",
    GOOGLE_CLIENT_ID,
    GOOGLE_JWKS_URL,
    SEED_ADMIN_EMAIL,
    FILE_SERVER_URL: "http://localhost:2001",
    PRESIGNED_URL_EXPIRATION_S: 900,
    PAYMENT_SERVICE_URL: "https://api.staging.payment.tamidi.com",
    LITELLM_URL: "https://litellm.tamidi.com",
    VINCA_INVOICE_BASE_URL: "https://proxy.tamidi.com:9999/demows.vin-hoadon.com",
    MISA_INVOICE_BASE_URL,
    //-- platform storage on an S3-compatible server (the bucket is created on first use):
    //--   docker run -d --name agent-fleet-s3 -p 8333:8333 chrislusf/seaweedfs server -s3 -dir=/data
    MEMORY_BUCKET_NAME: "agent-fleet-local",
    MEMORY_BUCKET_REGION: "us-east-1",
    MEMORY_S3_ENDPOINT: "http://localhost:8333",
    MEMORY_S3_ACCESS_KEY: "agentfleet",
    MEMORY_S3_SECRET_KEY: "agentfleet-local",
    //-- agent inboxes on the local Redis (the SQS driver also works against ElasticMQ: QUEUE_DRIVER=sqs + SQS_ENDPOINT)
    AGENT_QUEUE_PREFIX: "local-af",
    QUEUE_DRIVER: "redis",
};

export default config;
