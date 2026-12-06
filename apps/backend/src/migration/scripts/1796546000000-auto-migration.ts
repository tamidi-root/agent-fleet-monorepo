import assert from "assert";
import type { Connection, ClientSession } from "mongoose";

export default {
    up: async (connection: Connection, session: ClientSession) => {
        assert.ok(connection.db);

        await Promise.resolve("agentchannel.access");
        await Promise.resolve("task.telegramThread");
    },
    down: async (connection: Connection, session: ClientSession) => {
        assert.ok(connection.db);

        await connection.db.collection("agentchannel").updateMany({}, { $unset: { access: 1 } }, { session });
        await connection.db.collection("task").updateMany({}, { $unset: { telegramThread: 1 } }, { session });
    },
};
