import assert from "assert";
import type { Connection, ClientSession } from "mongoose";

export default {
    up: async (connection: Connection, session: ClientSession) => {
        assert.ok(connection.db);

        await connection.db
            .collection("chatread")
            .createIndex(
                { tenantId: 1, userId: 1, agentId: 1 },
                { name: "tenantId:1-userId:1-agentId:1", unique: true },
            );
        await Promise.resolve("chatread");
    },
    down: async (connection: Connection, session: ClientSession) => {
        assert.ok(connection.db);

        await connection.db
            .collection("chatread")
            .dropIndex("tenantId:1-userId:1-agentId:1")
            .catch((err) => console.log("Index not exists: chatread->tenantId:1-userId:1-agentId:1"));
        await connection.db.collection("chatread").drop();
    },
};
