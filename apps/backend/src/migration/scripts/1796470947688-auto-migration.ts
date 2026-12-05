import assert from "assert";
import type { Connection, ClientSession } from "mongoose";

export default {
    up: async (connection: Connection, session: ClientSession) => {
        assert.ok(connection.db);

        await connection.db
            .collection("ownkeyusageday")
            .createIndex(
                { tenantId: 1, day: 1, agentId: 1, part: 1 },
                { name: "tenantId:1-day:1-agentId:1-part:1", unique: true },
            );
        await Promise.resolve("ownkeyusageday");
    },
    down: async (connection: Connection, session: ClientSession) => {
        assert.ok(connection.db);

        await connection.db
            .collection("ownkeyusageday")
            .dropIndex("tenantId:1-day:1-agentId:1-part:1")
            .catch((err) => console.log("Index not exists: ownkeyusageday->tenantId:1-day:1-agentId:1-part:1"));
        await connection.db.collection("ownkeyusageday").drop();
    },
};
