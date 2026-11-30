import assert from "assert";
import type { Connection, ClientSession } from "mongoose";

export default {
    up: async (connection: Connection, session: ClientSession) => {
        assert.ok(connection.db);

        await connection.db
            .collection("memoryusage")
            .createIndex({ tenantId: 1, day: 1 }, { name: "tenantId:1-day:1", unique: true });
        await Promise.resolve("memoryusage");
        await Promise.resolve("tenant.memoryExternalId");
        await Promise.resolve("tenant.memoryConnectTokenHash");
        await Promise.resolve("tenant.memoryConnectExpiresAt");
        await Promise.resolve("tenant.memoryConnectionHash");
        await Promise.resolve("tenant.memoryStackId");
        await Promise.resolve("tenant.memoryVerifiedAt");
        await Promise.resolve("tenant.memoryDisconnectedAt");
        await Promise.resolve("tenant.memoryEmbedSource");
        await Promise.resolve("tenant.memoryEmbedProvider");
        await Promise.resolve("tenant.memoryEmbedModel");
        await Promise.resolve("tenant.memoryEmbedDim");
        await Promise.resolve("tenant.memoryUsageBytes");
        await Promise.resolve("tenant.memoryUsageAt");
        await Promise.resolve("agent.memoryVersion");
        await Promise.resolve("agent.memoryNodes");
        await Promise.resolve("agent.memoryBytes");
        await Promise.resolve("agent.memorySyncedAt");
        await Promise.resolve("agent.memoryPurgedAt");
    },
    down: async (connection: Connection, session: ClientSession) => {
        assert.ok(connection.db);

        await connection.db
            .collection("memoryusage")
            .dropIndex("tenantId:1-day:1")
            .catch((err) => console.log("Index not exists: memoryusage->tenantId:1-day:1"));
        await connection.db.collection("agent").updateMany({}, { $unset: { memoryPurgedAt: 1 } }, { session });
        await connection.db.collection("agent").updateMany({}, { $unset: { memorySyncedAt: 1 } }, { session });
        await connection.db.collection("agent").updateMany({}, { $unset: { memoryBytes: 1 } }, { session });
        await connection.db.collection("agent").updateMany({}, { $unset: { memoryNodes: 1 } }, { session });
        await connection.db.collection("agent").updateMany({}, { $unset: { memoryVersion: 1 } }, { session });
        await connection.db.collection("tenant").updateMany({}, { $unset: { memoryUsageAt: 1 } }, { session });
        await connection.db.collection("tenant").updateMany({}, { $unset: { memoryUsageBytes: 1 } }, { session });
        await connection.db.collection("tenant").updateMany({}, { $unset: { memoryEmbedDim: 1 } }, { session });
        await connection.db.collection("tenant").updateMany({}, { $unset: { memoryEmbedModel: 1 } }, { session });
        await connection.db.collection("tenant").updateMany({}, { $unset: { memoryEmbedProvider: 1 } }, { session });
        await connection.db.collection("tenant").updateMany({}, { $unset: { memoryEmbedSource: 1 } }, { session });
        await connection.db.collection("tenant").updateMany({}, { $unset: { memoryDisconnectedAt: 1 } }, { session });
        await connection.db.collection("tenant").updateMany({}, { $unset: { memoryVerifiedAt: 1 } }, { session });
        await connection.db.collection("tenant").updateMany({}, { $unset: { memoryStackId: 1 } }, { session });
        await connection.db.collection("tenant").updateMany({}, { $unset: { memoryConnectionHash: 1 } }, { session });
        await connection.db.collection("tenant").updateMany({}, { $unset: { memoryConnectExpiresAt: 1 } }, { session });
        await connection.db.collection("tenant").updateMany({}, { $unset: { memoryConnectTokenHash: 1 } }, { session });
        await connection.db.collection("tenant").updateMany({}, { $unset: { memoryExternalId: 1 } }, { session });
        await connection.db.collection("memoryusage").drop();
    },
};
