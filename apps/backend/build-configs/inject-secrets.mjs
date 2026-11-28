//-- CI only (same idea as myshop's sed step): write the backend secrets of one environment into
//-- src/config/<NODE_ENV>.ts, just before the closing `};` of its config object. Values come from
//-- GitHub Actions secrets that .github/workflows/deploy-backend.yml exposes as env vars.
//-- To add a secret: add it to Config (src/config/config.ts), to SECRET_NAMES, and to the workflow.
import { readFileSync, writeFileSync } from "fs";
import path from "path";
import url from "url";

const SECRET_NAMES = ["DB_CONNECTION"];

const environment = process.env.NODE_ENV;
if (environment !== "staging" && environment !== "production") {
    throw new Error(`NODE_ENV must be staging or production, got ${environment}`);
}

const __dirname = path.dirname(url.fileURLToPath(import.meta.url));
const file = path.resolve(__dirname, `../src/config/${environment}.ts`);
const source = readFileSync(file, "utf-8");

const lines = SECRET_NAMES.map((name) => {
    const value = process.env[name];
    if (!value) throw new Error(`missing GitHub secret ${name} for ${environment}`);
    return `    ${name}: ${JSON.stringify(value)},`;
});

const end = source.lastIndexOf("};");
if (end < 0) throw new Error(`no closing "};" in ${file}`);
writeFileSync(file, source.slice(0, end) + lines.join("\n") + "\n" + source.slice(end));
console.log(`injected ${SECRET_NAMES.join(", ")} into src/config/${environment}.ts`);
