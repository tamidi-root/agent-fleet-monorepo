import assert from "assert";
import type { Connection, ClientSession } from "mongoose";

export default {
    up: async (connection: Connection, session: ClientSession) => {
        assert.ok(connection.db);

        await connection.db
            .collection("browsersession")
            .createIndex({ tenantId: 1, createdAt: -1 }, { name: "tenantId:1-createdAt:-1" });
        await connection.db
            .collection("browsersession")
            .createIndex({ agentId: 1, status: 1 }, { name: "agentId:1-status:1" });
        await Promise.resolve("browsersession");
    },
    down: async (connection: Connection, session: ClientSession) => {
        assert.ok(connection.db);

        await connection.db
            .collection("browsersession")
            .dropIndex("agentId:1-status:1")
            .catch((err) => console.log("Index not exists: browsersession->agentId:1-status:1"));
        await connection.db
            .collection("browsersession")
            .dropIndex("tenantId:1-createdAt:-1")
            .catch((err) => console.log("Index not exists: browsersession->tenantId:1-createdAt:-1"));
        await connection.db.collection("browsersession").drop();
    },
};
