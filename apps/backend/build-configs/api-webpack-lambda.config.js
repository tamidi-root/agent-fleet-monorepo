import path from "path";
import url from "url";

import baseConfig from "./webpack.config.js";

const __dirname = path.dirname(url.fileURLToPath(import.meta.url));

export default baseConfig(path.resolve(__dirname, "../src/app-entries/lambda.entry.ts"), "../api-dist");
