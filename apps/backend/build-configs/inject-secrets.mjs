//-- CI only (same idea as myshop's sed step): write the backend secrets of one environment into
//-- src/config/<NODE_ENV>.ts, just before the closing `};` of its config object. Values come from
//-- GitHub Actions secrets that .github/workflows/deploy-backend.yml exposes as env vars.
//-- To add a secret: add it to Config (src/config/config.ts), to SECRET_NAMES, and to the workflow.
//-- Settings that aren't secret (GitHub Actions variables) are injected the same way.
import { readFileSync, writeFileSync } from "fs";
import path from "path";
import url from "url";

const SECRET_NAMES = ["DB_CONNECTION"];
//-- injected when set; JWT_SECRET falls back to a key generated once in the database (SigningKeyService)
//-- the billing ones are optional too: without them the Billing tab says what's missing
const OPTIONAL_SECRET_NAMES = [
    "JWT_SECRET",
    "PAYMENT_SERVICE_KEY",
    "PAYMENT_SERVICE_WEBHOOK_SECRET",
    //-- the platform LiteLLM (Platform tokens): without it the provider can't be added
    "LITELLM_MASTER_KEY",
    "SECRET_ENCRYPTION_KEY",
    "VN_PROXY_TOKEN",
    "MISA_CLIENT_ID",
    "MISA_CLIENT_SECRET",
    //-- our Google OAuth client's secret (the Google Chat read connector): without it nobody can sign in to one
    "GOOGLE_CHAT_CLIENT_SECRET",
    //-- the console's live events (sockets): without it the console still works, it just doesn't update by itself
    "REDIS_SERVER",
    //-- a GitHub variable, not a secret: the platform LiteLLM's URL (Platform tokens)
    "LITELLM_URL",
];

const environment = process.env.NODE_ENV;
if (environment !== "staging" && environment !== "production") {
    throw new Error(`NODE_ENV must be staging or production, got ${environment}`);
}

const __dirname = path.dirname(url.fileURLToPath(import.meta.url));
const file = path.resolve(__dirname, `../src/config/${environment}.ts`);
const source = readFileSync(file, "utf-8");

for (const name of SECRET_NAMES) {
    if (!process.env[name]) throw new Error(`missing GitHub secret ${name} for ${environment}`);
}

const injected = [...SECRET_NAMES, ...OPTIONAL_SECRET_NAMES.filter((name) => process.env[name])];
const lines = injected.map((name) => `    ${name}: ${JSON.stringify(process.env[name])},`);

const end = source.lastIndexOf("};");
if (end < 0) throw new Error(`no closing "};" in ${file}`);
writeFileSync(file, source.slice(0, end) + lines.join("\n") + "\n" + source.slice(end));
console.log(`injected ${injected.join(", ")} into src/config/${environment}.ts`);
