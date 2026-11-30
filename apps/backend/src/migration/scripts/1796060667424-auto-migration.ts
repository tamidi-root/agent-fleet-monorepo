import assert from "assert";
import type { Connection, ClientSession } from "mongoose";

export default {
    up: async (connection: Connection, session: ClientSession) => {
        assert.ok(connection.db);

        await connection.db.collection("task").createIndex({ ref: 1 }, { name: "ref:1", unique: true });
        await connection.db.collection("task").createIndex({ waitingOn: 1 }, { name: "waitingOn:1" });
        await connection.db
            .collection("task")
            .createIndex({ ownerAgentId: 1, status: 1 }, { name: "ownerAgentId:1-status:1" });
        await connection.db.collection("task").createIndex({ tenantId: 1, status: 1 }, { name: "tenantId:1-status:1" });
        await connection.db
            .collection("relaymessage")
            .createIndex(
                { tenantId: 1, dedupeKey: 1 },
                {
                    name: "tenantId:1-dedupeKey:1",
                    unique: true,
                    partialFilterExpression: { dedupeKey: { $exists: true } },
                },
            );
        await connection.db
            .collection("relaymessage")
            .createIndex({ tenantId: 1, threadKey: 1 }, { name: "tenantId:1-threadKey:1" });
        await connection.db.collection("inboxlease").createIndex({ agentId: 1 }, { name: "agentId:1" });
        await connection.db
            .collection("inboxlease")
            .createIndex({ leaseToken: 1 }, { name: "leaseToken:1", unique: true });
        await Promise.resolve("task");
        await Promise.resolve("relaymessage");
        await Promise.resolve("inboxlease");
        await Promise.resolve("agent.runtimeVersion");
        await Promise.resolve("agent.runtimeSeenAt");
    },
    down: async (connection: Connection, session: ClientSession) => {
        assert.ok(connection.db);

        await connection.db
            .collection("inboxlease")
            .dropIndex("leaseToken:1")
            .catch((err) => console.log("Index not exists: inboxlease->leaseToken:1"));
        await connection.db
            .collection("inboxlease")
            .dropIndex("agentId:1")
            .catch((err) => console.log("Index not exists: inboxlease->agentId:1"));
        await connection.db
            .collection("relaymessage")
            .dropIndex("tenantId:1-threadKey:1")
            .catch((err) => console.log("Index not exists: relaymessage->tenantId:1-threadKey:1"));
        await connection.db
            .collection("relaymessage")
            .dropIndex("tenantId:1-dedupeKey:1")
            .catch((err) => console.log("Index not exists: relaymessage->tenantId:1-dedupeKey:1"));
        await connection.db
            .collection("task")
            .dropIndex("tenantId:1-status:1")
            .catch((err) => console.log("Index not exists: task->tenantId:1-status:1"));
        await connection.db
            .collection("task")
            .dropIndex("ownerAgentId:1-status:1")
            .catch((err) => console.log("Index not exists: task->ownerAgentId:1-status:1"));
        await connection.db
            .collection("task")
            .dropIndex("waitingOn:1")
            .catch((err) => console.log("Index not exists: task->waitingOn:1"));
        await connection.db
            .collection("task")
            .dropIndex("ref:1")
            .catch((err) => console.log("Index not exists: task->ref:1"));
        await connection.db.collection("agent").updateMany({}, { $unset: { runtimeSeenAt: 1 } }, { session });
        await connection.db.collection("agent").updateMany({}, { $unset: { runtimeVersion: 1 } }, { session });
        await connection.db.collection("inboxlease").drop();
        await connection.db.collection("relaymessage").drop();
        await connection.db.collection("task").drop();
    },
};
