import { AbstractLogger, Errors, getServiceProvider } from "@clairejs/core";
import { ExpressWrapper } from "@clairejs/server";

import { config } from "../config/config";
import { serverFactory } from "../app";
import { runMigrations } from "../migrate";

const injector = getServiceProvider().getInjector();
const logger = injector.resolve(AbstractLogger);

(async () => {
    const port = Number(config.PORT);
    if (!port) {
        throw Errors.SYSTEM_ERROR("PORT not set");
    }
    //-- SKIP_MIGRATIONS=1 while models are mid-change (no migration generated yet)
    if (!process.env.SKIP_MIGRATIONS) {
        await runMigrations();
    }
    const server = await serverFactory();
    await new ExpressWrapper(server).listen(port);
    return port;
})()
    .then((port) => {
        logger.info(`Server is listening at port ${port}`);
    })
    .catch((err) => {
        logger.error(err);
        process.exit(1);
    });
