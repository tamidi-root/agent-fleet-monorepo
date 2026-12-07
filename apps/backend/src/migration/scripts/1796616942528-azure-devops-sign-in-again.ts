import assert from "assert";
import type { ClientSession, Connection } from "mongoose";

//-- Azure DevOps signs in with our own Entra app and a token for the Azure DevOps API, used by Microsoft's server run on
//-- the agent's computer (docs/connector-sign-in-plan.md §12). Tokens from the tenant owner's own app were for the
//-- hosted server and don't work there: the connectors sign in again. Their client (the tenant owner's app) goes too;
//-- the token version grows so that a save still on its way from the secretary loses.
export default {
    up: async (connection: Connection, session: ClientSession) => {
        assert.ok(connection.db);

        await connection.db
            .collection("connector")
            .updateMany(
                { catalogId: "azure-devops" },
                { $unset: { secret: "", client: "", refresh: "", tokenExpiresAt: "", tokenIssuedAt: "" }, $set: { signInState: "NOT_SIGNED_IN" }, $inc: { tokenVersion: 1 } },
                { session },
            );
    },
    //-- the old sign-ins can't come back
    down: async (connection: Connection) => {
        assert.ok(connection.db);
    },
};
