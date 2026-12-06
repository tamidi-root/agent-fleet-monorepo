import { defineConfig, devices } from "@playwright/test";

//-- Local end-to-end run on its own ports and database:
//--   fake Google :4999 · fake payment service + VIN-CA :4998 · API :4200 (fresh DB agent-fleet-e2e, real migrations)
//--   · console :5273 · admin :5274
//-- Needs a MongoDB replica set on localhost:27027 (see apps/backend/.env).
const DB = process.env.E2E_DB_CONNECTION || "mongodb://localhost:27027/agent-fleet-e2e?replicaSet=rs0&directConnection=true";
//-- for tests that set up state the UI can't produce yet (e.g. an agent that has worked)
export const E2E_DB = DB;
const API = "http://localhost:4200";

export const CONSOLE_URL = "http://localhost:5273";
export const ADMIN_URL = "http://localhost:5274";
export const API_URL = API;
export const FAKE_PAYMENT_URL = "http://localhost:4998";
//-- the e2e backend's billing secrets: explicit, so the keys in apps/backend/.env are never used here
export const PAYMENT_WEBHOOK_SECRET = "whsec_e2e";
const BILLING_ENV = {
    //-- SePay's page returns through the API, which sends the browser on to the admin
    API_PUBLIC_URL: API,
    ADMIN_WEB_URL: ADMIN_URL,
    CONSOLE_WEB_URL: CONSOLE_URL,
    PAYMENT_SERVICE_URL: FAKE_PAYMENT_URL,
    PAYMENT_SERVICE_KEY: "pk_e2e.secret",
    PAYMENT_SERVICE_WEBHOOK_SECRET: PAYMENT_WEBHOOK_SECRET,
    SECRET_ENCRYPTION_KEY: Buffer.alloc(32, 7).toString("base64"),
    VINCA_INVOICE_BASE_URL: FAKE_PAYMENT_URL,
    VN_PROXY_TOKEN: "",
    MISA_CLIENT_ID: "",
    MISA_CLIENT_SECRET: "",
};

//-- the e2e backend's agent queues: the Redis driver (same contract as SQS), under a prefix of its own per run
//-- one prefix per run, kept in the environment so the test workers (which load this file again) use the same one
process.env.E2E_QUEUE_PREFIX ??= `e2e-af-${Date.now()}`;
export const QUEUE_PREFIX = process.env.E2E_QUEUE_PREFIX;
//-- e2e's own Redis namespace: the local dev backend uses the same Redis (agent-fleet:local)
export const REDIS_NAMESPACE = "agent-fleet:e2e";
//-- the task sweep every minute, so the sweeper test needn't wait 10
const QUEUE_ENV = { QUEUE_DRIVER: "redis", AGENT_QUEUE_PREFIX: QUEUE_PREFIX, REDIS_NAMESPACE, TASK_SWEEP_CRON: "* * * * *" };

export default defineConfig({
    testDir: "./tests",
    fullyParallel: false,
    workers: 1,
    timeout: 60_000,
    expect: { timeout: 10_000 },
    reporter: [["list"], ["html", { open: "never" }]],
    use: {
        ...devices["Desktop Chrome"],
        viewport: { width: 1440, height: 960 },
        trace: "retain-on-failure",
        screenshot: "only-on-failure",
    },
    webServer: [
        {
            command: "node ./support/fake-google.mjs",
            url: "http://localhost:4999/certs",
            reuseExistingServer: true,
        },
        {
            //-- in-memory state: a fresh one per run
            command: "node ./support/fake-payment.mjs",
            port: 4998,
            reuseExistingServer: false,
        },
        {
            //-- uploads (avatars) in local env go to the ClaireJS file server
            command: "rm -rf /tmp/af-e2e-bucket && cd ../apps/backend && node ./node_modules/@clairejs/file-server/dist/index.js",
            port: 2001,
            reuseExistingServer: true,
            env: { PORT: "2001", SIZE: "5000000", BUCKET: "/tmp/af-e2e-bucket" },
        },
        {
            command:
                "node ./support/reset-db.mjs && cd ../apps/backend && npx webpack --config ./build-configs/api-webpack-express.config.js --mode development --output-path ./local-dist/e2e && node --enable-source-maps ./local-dist/e2e/index.js",
            url: `${API}/health`,
            timeout: 180_000,
            reuseExistingServer: false,
            env: { PORT: "4200", DB_CONNECTION: DB, GOOGLE_JWKS_URL: "http://localhost:4999/certs", NODE_ENV: "local", ...BILLING_ENV, ...QUEUE_ENV },
        },
        {
            command: "cd ../apps/console-web && npx vite --port 5273 --strictPort --bypass-lock",
            url: "http://localhost:5273",
            reuseExistingServer: false,
            env: { VITE_API_URL: API },
        },
        {
            command: "cd ../apps/admin-web && npx vite --port 5274 --strictPort --bypass-lock",
            url: "http://localhost:5274",
            reuseExistingServer: false,
            env: { VITE_API_URL: API },
        },
    ],
});
