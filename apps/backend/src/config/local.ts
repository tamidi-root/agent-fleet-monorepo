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
    VINCA_INVOICE_BASE_URL: "https://proxy.tamidi.com:9999/demows.vin-hoadon.com",
    MISA_INVOICE_BASE_URL,
    //-- ElasticMQ: docker run -d --name agent-fleet-sqs -p 9324:9324 softwaremill/elasticmq-native
    AGENT_QUEUE_PREFIX: "local-af",
    SQS_ENDPOINT: "http://localhost:9324",
    SQS_REGION: "us-east-1",
};

export default config;
