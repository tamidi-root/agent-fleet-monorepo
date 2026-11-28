import path from "path";
import url from "url";

import baseConfig from "./webpack.config.js";

const __dirname = path.dirname(url.fileURLToPath(import.meta.url));

//-- local only: the same bundle as the Lambda, served by Express on config.PORT
export default baseConfig(path.resolve(__dirname, "../src/app-entries/express.entry.ts"), "../local-dist/api");
