//-- CI only: write the backend secrets for one environment into src/config/secrets.generated.ts.
//-- Values come from GitHub Actions secrets exposed as env vars by .github/workflows/deploy-backend.yml.
//-- Add a name here and map it in the workflow's "Inject secrets" step.
import { writeFileSync } from "fs";
import path from "path";
import url from "url";

const SECRET_NAMES = [];

const __dirname = path.dirname(url.fileURLToPath(import.meta.url));
const secrets = Object.fromEntries(
    SECRET_NAMES.map((name) => {
        const value = process.env[name];
        if (!value) throw new Error(`missing secret ${name} for ${process.env.NODE_ENV}`);
        return [name, value];
    }),
);

writeFileSync(
    path.resolve(__dirname, "../src/config/secrets.generated.ts"),
    `//-- generated in CI by build-configs/inject-secrets.mjs; keep the committed version empty\nexport default ${JSON.stringify(secrets, null, 4)};\n`,
);
console.log(`injected ${SECRET_NAMES.length} secret(s)`);
