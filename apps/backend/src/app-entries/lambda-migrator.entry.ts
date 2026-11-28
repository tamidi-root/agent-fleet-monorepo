import { runMigrations } from "../migrate";

//-- The migrator Lambda (<env>-<appId>-api-migrator), as in myshop-v2: the deploy workflow updates and invokes it
//-- before the API, and ships the API only if it succeeds. A failing migration throws, which the invocation reports
//-- as a function error.
export const handler = async () => await runMigrations();
