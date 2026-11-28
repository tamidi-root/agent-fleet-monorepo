import type { MigrationModule } from "@clairejs/orm";

import metadata from "./metadata.json";

//-- Scripts are bundled by webpack (both the Lambda and the local build), keyed by file name, in order.
const context = import.meta.webpackContext("./scripts/", { recursive: false, regExp: /\.ts$/ });

const modules = context
    .keys()
    .sort()
    .reduce<Record<string, MigrationModule>>((collector, key) => {
        collector[key.replace(/^\.\//, "").replace(/\.ts$/, "")] = (context(key) as { default: MigrationModule }).default;
        return collector;
    }, {});

export { metadata, modules };
