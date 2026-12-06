import assert from "assert";
import type { Connection, ClientSession } from "mongoose";

export default {
    up: async (connection: Connection, session: ClientSession) => {
        assert.ok(connection.db);

        await connection.db
            .collection("memorylayer")
            .createIndex({ tenantId: 1, projectId: 1 }, { name: "tenantId:1-projectId:1", unique: true });
        await Promise.resolve("memorylayer");
    },
    down: async (connection: Connection, session: ClientSession) => {
        assert.ok(connection.db);

        await connection.db
            .collection("memorylayer")
            .dropIndex("tenantId:1-projectId:1")
            .catch((err) => console.log("Index not exists: memorylayer->tenantId:1-projectId:1"));
        await connection.db.collection("memorylayer").drop();
    },
};
