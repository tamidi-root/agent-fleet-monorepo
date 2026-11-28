import assert from "assert";
import type { Connection, ClientSession } from "mongoose";

export default {
    up: async (connection: Connection, session: ClientSession) => {
        assert.ok(connection.db);

        await connection.db.collection("systemsetting").updateMany({}, { $unset: { PRORATION: 1 } }, { session });
        await Promise.resolve("systemsetting.QUOTE_CURRENCY");
        await Promise.resolve("systemsetting.QUOTE_RATIO");
    },
    down: async (connection: Connection, session: ClientSession) => {
        assert.ok(connection.db);

        await connection.db.collection("systemsetting").updateMany({}, { $unset: { QUOTE_RATIO: 1 } }, { session });
        await connection.db.collection("systemsetting").updateMany({}, { $unset: { QUOTE_CURRENCY: 1 } }, { session });
        await Promise.resolve("systemsetting.PRORATION");
    },
};
