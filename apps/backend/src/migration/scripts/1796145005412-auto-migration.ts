import assert from "assert";
import type { Connection, ClientSession } from "mongoose";

export default {
    up: async (connection: Connection, session: ClientSession) => {
        assert.ok(connection.db);

        await connection.db.collection("knowledgeitem").createIndex({ tenantId: 1 }, { name: "tenantId:1" });
        await Promise.resolve("knowledgeitem.projectId");
        await Promise.resolve("knowledgeitem.updatedBy");
    },
    down: async (connection: Connection, session: ClientSession) => {
        assert.ok(connection.db);

        await connection.db
            .collection("knowledgeitem")
            .dropIndex("tenantId:1")
            .catch((err) => console.log("Index not exists: knowledgeitem->tenantId:1"));
        await connection.db.collection("knowledgeitem").updateMany({}, { $unset: { updatedBy: 1 } }, { session });
        await Promise.resolve("knowledgeitem.projectId");
    },
};
