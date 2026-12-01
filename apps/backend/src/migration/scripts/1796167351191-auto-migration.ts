import assert from "assert";
import type { Connection, ClientSession } from "mongoose";

export default {
    up: async (connection: Connection, session: ClientSession) => {
        assert.ok(connection.db);

        await Promise.resolve("skill.tenantId");
        await Promise.resolve("skill.updatedBy");
        await Promise.resolve("skillversion.content");
    },
    down: async (connection: Connection, session: ClientSession) => {
        assert.ok(connection.db);

        await connection.db.collection("skillversion").updateMany({}, { $unset: { content: 1 } }, { session });
        await connection.db.collection("skill").updateMany({}, { $unset: { updatedBy: 1 } }, { session });
        await connection.db.collection("skill").updateMany({}, { $unset: { tenantId: 1 } }, { session });
    },
};
