import path from "path";
import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

// https://vite.dev/config/ — Vite 8 (oxc) emits the decorator metadata ClaireJS injection reads
export default defineConfig({
    plugins: [react()],
    resolve: {
        alias: {
            common: path.resolve(__dirname, "../../shared/common/src/index.ts"),
        },
    },
    //-- @clairejs packages read process.env
    define: { "process.env": {} },
    //-- ClaireJS keys DTO/store metadata by class name: keep names when minifying (as myshop-v2)
    build: {
        minify: "terser",
        terserOptions: { keep_classnames: true, keep_fnames: true },
    },
    server: { port: 5173, strictPort: true },
    //-- reached through the aliased common sources, so the dev server would only find it on first use and reload the page
    optimizeDeps: { include: ["@hpke/core"] },
});
