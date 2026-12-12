import assert from "assert";
import type { Connection, ClientSession } from "mongoose";

export default {
    up: async (connection: Connection, session: ClientSession) => {
        assert.ok(connection.db);

        await connection.db
            .collection("teamchatread")
            .createIndex(
                { tenantId: 1, userId: 1, projectId: 1 },
                { name: "tenantId:1-userId:1-projectId:1", unique: true },
            );
        await Promise.resolve("teamchatread");
        await Promise.resolve("relaymessage.mentionAgentIds");
    },
    down: async (connection: Connection, session: ClientSession) => {
        assert.ok(connection.db);

        await connection.db
            .collection("teamchatread")
            .dropIndex("tenantId:1-userId:1-projectId:1")
            .catch((err) => console.log("Index not exists: teamchatread->tenantId:1-userId:1-projectId:1"));
        await connection.db.collection("relaymessage").updateMany({}, { $unset: { mentionAgentIds: 1 } }, { session });
        await connection.db.collection("teamchatread").drop();
    },
};
