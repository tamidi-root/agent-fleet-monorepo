import assert from "assert";
import type { Connection, ClientSession } from "mongoose";

export default {
    up: async (connection: Connection, session: ClientSession) => {
        assert.ok(connection.db);

        await connection.db.collection("memorymove").createIndex({ tenantId: 1 }, { name: "tenantId:1" });
        await Promise.resolve("memorymove");
    },
    down: async (connection: Connection, session: ClientSession) => {
        assert.ok(connection.db);

        await connection.db
            .collection("memorymove")
            .dropIndex("tenantId:1")
            .catch((err) => console.log("Index not exists: memorymove->tenantId:1"));
        await connection.db.collection("memorymove").drop();
    },
};
