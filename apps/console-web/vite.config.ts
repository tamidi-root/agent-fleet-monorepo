import path from "path";
import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

// https://vite.dev/config/
export default defineConfig({
    plugins: [react()],
    resolve: {
        alias: {
            common: path.resolve(__dirname, "../../shared/common/src/index.ts"),
        },
    },
});
