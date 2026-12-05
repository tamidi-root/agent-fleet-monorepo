import assert from "assert";
import type { Connection, ClientSession } from "mongoose";

export default {
    up: async (connection: Connection, session: ClientSession) => {
        assert.ok(connection.db);

        await Promise.resolve("task.emailThread");
        await Promise.resolve("task.giver");
    },
    down: async (connection: Connection, session: ClientSession) => {
        assert.ok(connection.db);

        await connection.db.collection("task").updateMany({}, { $unset: { emailThread: 1, giver: 1 } }, { session });
    },
};
