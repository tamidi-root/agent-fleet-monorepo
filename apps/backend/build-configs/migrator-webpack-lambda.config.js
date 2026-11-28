import path from "path";
import url from "url";

import baseConfig from "./webpack.config.js";

const __dirname = path.dirname(url.fileURLToPath(import.meta.url));

//-- the migrator Lambda: the deploy workflow runs it before shipping the API
export default baseConfig(path.resolve(__dirname, "../src/app-entries/lambda-migrator.entry.ts"), "../migrator-dist");
