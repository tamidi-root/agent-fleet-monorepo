import path from "path";
import url from "url";

import baseConfig from "./webpack.config.js";

const __dirname = path.dirname(url.fileURLToPath(import.meta.url));

//-- local only: runs pending migrations, or writes a new script into src/migration when models changed
export default baseConfig(path.resolve(__dirname, "../src/app-entries/local-migrator.ts"), "../local-dist/migrator");
