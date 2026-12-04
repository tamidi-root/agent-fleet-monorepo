import assert from "assert";
import type { Connection, ClientSession } from "mongoose";

export default {
    up: async (connection: Connection, session: ClientSession) => {
        assert.ok(connection.db);

        await connection.db.collection("slackthread").drop();
        await connection.db.collection("relaymessage").updateMany({}, { $unset: { slack: 1 } }, { session });
        await Promise.resolve("task.larkThread");
    },
    down: async (connection: Connection, session: ClientSession) => {
        assert.ok(connection.db);

        await connection.db.collection("task").updateMany({}, { $unset: { larkThread: 1 } }, { session });
        await Promise.resolve("relaymessage.slack");
        await Promise.resolve("slackthread");
    },
};
