import assert from "assert";
import type { Connection, ClientSession } from "mongoose";

export default {
    up: async (connection: Connection, session: ClientSession) => {
        assert.ok(connection.db);

        await connection.db.collection("agentgitkey").createIndex({ ref: 1 }, { name: "ref:1", unique: true });
        await connection.db.collection("agentgitkey").createIndex({ agentId: 1 }, { name: "agentId:1", unique: true });
        await connection.db.collection("agentgitkey").createIndex({ tenantId: 1 }, { name: "tenantId:1" });
        await connection.db.collection("project").updateMany({}, { $unset: { twoReviewers: 1 } }, { session });
        await Promise.resolve("agentgitkey");
        await Promise.resolve("project.environments");
        await Promise.resolve("agentjob.taskId");
        await Promise.resolve("agentjob.expiresAt");
        await Promise.resolve("agentconnection.identity");
    },
    down: async (connection: Connection, session: ClientSession) => {
        assert.ok(connection.db);

        await connection.db
            .collection("agentgitkey")
            .dropIndex("tenantId:1")
            .catch((err) => console.log("Index not exists: agentgitkey->tenantId:1"));
        await connection.db
            .collection("agentgitkey")
            .dropIndex("agentId:1")
            .catch((err) => console.log("Index not exists: agentgitkey->agentId:1"));
        await connection.db
            .collection("agentgitkey")
            .dropIndex("ref:1")
            .catch((err) => console.log("Index not exists: agentgitkey->ref:1"));
        await connection.db.collection("agentconnection").updateMany({}, { $unset: { identity: 1 } }, { session });
        await connection.db.collection("agentjob").updateMany({}, { $unset: { expiresAt: 1 } }, { session });
        await connection.db.collection("agentjob").updateMany({}, { $unset: { taskId: 1 } }, { session });
        await connection.db.collection("project").updateMany({}, { $unset: { environments: 1 } }, { session });
        await connection.db.collection("agentgitkey").drop();
        await Promise.resolve("project.twoReviewers");
    },
};
