import assert from "assert";
import type { Connection, ClientSession } from "mongoose";

export default {
    up: async (connection: Connection, session: ClientSession) => {
        assert.ok(connection.db);

        await connection.db.collection("connectorrequest").createIndex({ connectorId: 1 }, { name: "connectorId:1" });
        await connection.db
            .collection("connectorrequest")
            .createIndex({ tenantId: 1, status: 1 }, { name: "tenantId:1-status:1" });
        await connection.db.collection("agentgitkey").createIndex({ ref: 1 }, { name: "ref:1", unique: true });
        await connection.db.collection("agentgitkey").createIndex({ agentId: 1 }, { name: "agentId:1", unique: true });
        await connection.db.collection("agentgitkey").createIndex({ tenantId: 1 }, { name: "tenantId:1" });
        await connection.db.collection("project").updateMany({}, { $unset: { twoReviewers: 1 } }, { session });
        await Promise.resolve("connectorrequest");
        await Promise.resolve("agentgitkey");
        await Promise.resolve("project.environments");
        await Promise.resolve("agentjob.taskId");
        await Promise.resolve("agentjob.expiresAt");
        await Promise.resolve("connector.client");
        await Promise.resolve("connector.refresh");
        //-- the sign-in record is required: connectors made before it are not signed in (docs/connector-sign-in-plan.md §7)
        await connection.db.collection("connector").updateMany({ signInState: { $exists: false } }, { $set: { signInState: "NOT_SIGNED_IN", tokenVersion: 0 } }, { session });
        await Promise.resolve("connector.signInState");
        await Promise.resolve("connector.tokenVersion");
        await Promise.resolve("connector.tokenExpiresAt");
        await Promise.resolve("connector.tokenIssuedAt");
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
        await connection.db
            .collection("connectorrequest")
            .dropIndex("tenantId:1-status:1")
            .catch((err) => console.log("Index not exists: connectorrequest->tenantId:1-status:1"));
        await connection.db
            .collection("connectorrequest")
            .dropIndex("connectorId:1")
            .catch((err) => console.log("Index not exists: connectorrequest->connectorId:1"));
        await connection.db.collection("connector").updateMany({}, { $unset: { tokenIssuedAt: 1 } }, { session });
        await connection.db.collection("connector").updateMany({}, { $unset: { tokenExpiresAt: 1 } }, { session });
        await connection.db.collection("connector").updateMany({}, { $unset: { tokenVersion: 1 } }, { session });
        await connection.db.collection("connector").updateMany({}, { $unset: { signInState: 1 } }, { session });
        await connection.db.collection("connector").updateMany({}, { $unset: { refresh: 1 } }, { session });
        await connection.db.collection("connector").updateMany({}, { $unset: { client: 1 } }, { session });
        await connection.db.collection("agentjob").updateMany({}, { $unset: { expiresAt: 1 } }, { session });
        await connection.db.collection("agentjob").updateMany({}, { $unset: { taskId: 1 } }, { session });
        await connection.db.collection("project").updateMany({}, { $unset: { environments: 1 } }, { session });
        await connection.db.collection("agentgitkey").drop();
        await connection.db.collection("connectorrequest").drop();
        await Promise.resolve("project.twoReviewers");
    },
};
