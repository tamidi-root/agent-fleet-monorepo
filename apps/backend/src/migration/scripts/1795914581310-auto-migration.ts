import assert from "assert";
import type { Connection, ClientSession } from "mongoose";

export default {
    up: async (connection: Connection, session: ClientSession) => {
        assert.ok(connection.db);

        await connection.db.collection("job").createIndex({ jobName: 1 }, { name: "jobName:1" });
        await connection.db
            .collection("computer")
            .createIndex(
                { tokenHash: 1 },
                { name: "tokenHash:1", unique: true, partialFilterExpression: { tokenHash: { $exists: true } } },
            );
        await connection.db
            .collection("computer")
            .createIndex(
                { tenantId: 1, name: 1 },
                { name: "tenantId:1-name:1", unique: true, partialFilterExpression: { active: { $exists: true } } },
            );
        await connection.db.collection("tenant").updateMany({}, { $unset: { registrationTokenHash: 1 } }, { session });
        await connection.db.collection("tenant").updateMany({}, { $unset: { registrationTokenLast4: 1 } }, { session });
        await connection.db.collection("computer").updateMany({}, { $unset: { slots: 1 } }, { session });
        await connection.db.collection("agent").updateMany({}, { $unset: { computerSize: 1 } }, { session });
        await Promise.resolve("job");
        await Promise.resolve("computer.name");
        await Promise.resolve("computer.kind");
        await Promise.resolve("computer.active");
        await Promise.resolve("computer.endReason");
        await Promise.resolve("computer.createdBy");
        await Promise.resolve("computer.tokenHash");
        await Promise.resolve("computer.tokenLast4");
        await Promise.resolve("computer.tokenExpiresAt");
        await Promise.resolve("computer.publicKey");
        await Promise.resolve("computer.lastAuthTs");
        await Promise.resolve("computer.agentId");
        await Promise.resolve("computer.fleetHostVersion");
        await Promise.resolve("computer.memoryGb");
        await Promise.resolve("computer.containerRuntime");
        await Promise.resolve("computer.rootless");
        await Promise.resolve("computer.registeredAt");
        await Promise.resolve("computer.removedAt");
        await Promise.resolve("computer.cleanupAckAt");
        await Promise.resolve("computer.deletedAt");
        await Promise.resolve("activity.actorUserId");
        await Promise.resolve("activity.objectType");
        await Promise.resolve("activity.objectId");
    },
    down: async (connection: Connection, session: ClientSession) => {
        assert.ok(connection.db);

        await connection.db
            .collection("computer")
            .dropIndex("tenantId:1-name:1")
            .catch((err) => console.log("Index not exists: computer->tenantId:1-name:1"));
        await connection.db
            .collection("computer")
            .dropIndex("tokenHash:1")
            .catch((err) => console.log("Index not exists: computer->tokenHash:1"));
        await connection.db
            .collection("job")
            .dropIndex("jobName:1")
            .catch((err) => console.log("Index not exists: job->jobName:1"));
        await connection.db.collection("activity").updateMany({}, { $unset: { objectId: 1 } }, { session });
        await connection.db.collection("activity").updateMany({}, { $unset: { objectType: 1 } }, { session });
        await connection.db.collection("activity").updateMany({}, { $unset: { actorUserId: 1 } }, { session });
        await connection.db.collection("computer").updateMany({}, { $unset: { deletedAt: 1 } }, { session });
        await connection.db.collection("computer").updateMany({}, { $unset: { cleanupAckAt: 1 } }, { session });
        await connection.db.collection("computer").updateMany({}, { $unset: { removedAt: 1 } }, { session });
        await connection.db.collection("computer").updateMany({}, { $unset: { registeredAt: 1 } }, { session });
        await connection.db.collection("computer").updateMany({}, { $unset: { rootless: 1 } }, { session });
        await connection.db.collection("computer").updateMany({}, { $unset: { containerRuntime: 1 } }, { session });
        await connection.db.collection("computer").updateMany({}, { $unset: { memoryGb: 1 } }, { session });
        await connection.db.collection("computer").updateMany({}, { $unset: { fleetHostVersion: 1 } }, { session });
        await connection.db.collection("computer").updateMany({}, { $unset: { agentId: 1 } }, { session });
        await connection.db.collection("computer").updateMany({}, { $unset: { lastAuthTs: 1 } }, { session });
        await connection.db.collection("computer").updateMany({}, { $unset: { publicKey: 1 } }, { session });
        await connection.db.collection("computer").updateMany({}, { $unset: { tokenExpiresAt: 1 } }, { session });
        await connection.db.collection("computer").updateMany({}, { $unset: { tokenLast4: 1 } }, { session });
        await connection.db.collection("computer").updateMany({}, { $unset: { tokenHash: 1 } }, { session });
        await connection.db.collection("computer").updateMany({}, { $unset: { createdBy: 1 } }, { session });
        await connection.db.collection("computer").updateMany({}, { $unset: { endReason: 1 } }, { session });
        await connection.db.collection("computer").updateMany({}, { $unset: { active: 1 } }, { session });
        await Promise.resolve("computer.kind");
        await Promise.resolve("computer.name");
        await connection.db.collection("job").drop();
        await Promise.resolve("agent.computerSize");
        await Promise.resolve("computer.slots");
        await Promise.resolve("tenant.registrationTokenLast4");
        await Promise.resolve("tenant.registrationTokenHash");
    },
};
