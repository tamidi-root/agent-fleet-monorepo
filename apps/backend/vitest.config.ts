import path from "path";
import { defineConfig } from "vitest/config";

export default defineConfig({
    resolve: {
        alias: {
            common: path.resolve(__dirname, "../../shared/common/src"),
        },
    },
    test: {
        include: ["./test/**/*.test.ts"],
        env: {
            NODE_ENV: "local",
        },
        server: {
            deps: {
                //-- @clairejs dist uses extensionless ESM imports
                inline: [/@clairejs/],
            },
        },
    },
});
