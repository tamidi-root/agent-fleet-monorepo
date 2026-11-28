import { AbstractLogger, Errors, getServiceProvider } from "@clairejs/core";
import { type MigrationError, type MigrationMetadata, MongoDbMigrator } from "@clairejs/orm";
import fs from "fs";
import path from "path";

import "./app";
import { config } from "./config/config";
import { metadata, modules } from "./migration";

export const runMigrations = async (options?: { writeNewScripts?: boolean }) => {
    const logger = getServiceProvider().getInjector().resolve(AbstractLogger);
    const migrator = new MongoDbMigrator(config.DB_CONNECTION, logger);

    try {
        await migrator.migrate(
            async () => metadata as MigrationMetadata[],
            async () => modules,
        );
        return { message: "MIGRATION_SUCCESS" };
    } catch (err) {
        const { metadata: nextMetadata, script, scriptName } = err as MigrationError;

        if (!nextMetadata || !script || !scriptName) {
            throw err;
        }

        if (options?.writeNewScripts) {
            //-- run from apps/backend
            const folder = path.resolve(process.cwd(), "src/migration");
            fs.writeFileSync(path.join(folder, "metadata.json"), nextMetadata);
            fs.writeFileSync(path.join(folder, "scripts", scriptName), script);
            logger.info(`New migration created at: src/migration/scripts/${scriptName}`);
        }

        throw Errors.SYSTEM_ERROR(`Models changed without a migration, review needed: ${scriptName}`);
    }
};
