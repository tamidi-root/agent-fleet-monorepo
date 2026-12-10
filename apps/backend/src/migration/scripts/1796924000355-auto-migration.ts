import assert from "assert";
import type { Connection, ClientSession } from "mongoose";

export default {
    up: async (connection: Connection, session: ClientSession) => {
        assert.ok(connection.db);

        await Promise.resolve("connector.signedInAt");
    },
    down: async (connection: Connection, session: ClientSession) => {
        assert.ok(connection.db);

        await connection.db.collection("connector").updateMany({}, { $unset: { signedInAt: 1 } }, { session });
    },
};
