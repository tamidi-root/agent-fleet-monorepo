import assert from "assert";
import type { ClientSession, Connection } from "mongoose";

//-- GitHub signs in with our own GitHub App ("Tamidi Agents", the device flow) instead of the tenant owner's own app
//-- (docs/connector-sign-in-plan.md §13). Tokens from the tenant owner's app would keep working only until their
//-- refresh, which needs that app's secret: the connectors sign in again. Their client (the tenant owner's app) goes
//-- too; the token version grows so that a save still on its way from the secretary loses.
export default {
    up: async (connection: Connection, session: ClientSession) => {
        assert.ok(connection.db);

        await connection.db
            .collection("connector")
            .updateMany(
                { catalogId: "github" },
                { $unset: { secret: "", client: "", refresh: "", tokenExpiresAt: "", tokenIssuedAt: "" }, $set: { signInState: "NOT_SIGNED_IN" }, $inc: { tokenVersion: 1 } },
                { session },
            );
    },
    //-- the old sign-ins can't come back
    down: async (connection: Connection) => {
        assert.ok(connection.db);
    },
};
