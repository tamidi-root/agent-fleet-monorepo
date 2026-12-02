import assert from "assert";
import type { Connection, ClientSession } from "mongoose";

export default {
    up: async (connection: Connection, session: ClientSession) => {
        assert.ok(connection.db);

        await Promise.resolve("tenantmember.attentionSeenAt");
    },
    down: async (connection: Connection, session: ClientSession) => {
        assert.ok(connection.db);

        await connection.db.collection("tenantmember").updateMany({}, { $unset: { attentionSeenAt: 1 } }, { session });
    },
};
