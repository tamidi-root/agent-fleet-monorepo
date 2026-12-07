import assert from "assert";
import type { ClientSession, Connection } from "mongoose";

//-- An agent's git key no longer records where the tenant owner says it is added: the agent checks it on the hosts its
//-- projects use by itself.
export default {
    up: async (connection: Connection, session: ClientSession) => {
        assert.ok(connection.db);

        await connection.db.collection("agentgitkey").updateMany({}, { $unset: { addedGithub: "", addedAzure: "" } }, { session });
    },
    //-- what the tenant owner ticked isn't kept
    down: async (connection: Connection) => {
        assert.ok(connection.db);
    },
};
