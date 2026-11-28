import { defineConfig } from "vitest/config";

export default defineConfig({
    test: {
        include: ["./test/**/*.test.ts"],
        server: {
            deps: {
                //-- @clairejs dist uses extensionless ESM imports
                inline: [/@clairejs/],
            },
        },
    },
});
