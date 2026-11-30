import assert from "assert";
import type { Connection, ClientSession } from "mongoose";

export default {
    up: async (connection: Connection, session: ClientSession) => {
        assert.ok(connection.db);

        await connection.db
            .collection("memorysetting")
            .createIndex({ connectionHash: 1 }, { name: "connectionHash:1" });
        await connection.db
            .collection("memorysetting")
            .createIndex({ tenantId: 1, settingKey: 1 }, { name: "tenantId:1-settingKey:1", unique: true });
        await connection.db.collection("memorymove").createIndex({ agentId: 1 }, { name: "agentId:1" });
        await connection.db.collection("tenant").updateMany({}, { $unset: { memoryProvider: 1 } }, { session });
        await connection.db.collection("tenant").updateMany({}, { $unset: { memoryBucket: 1 } }, { session });
        await connection.db.collection("tenant").updateMany({}, { $unset: { memoryLocation: 1 } }, { session });
        await connection.db.collection("tenant").updateMany({}, { $unset: { memoryPrincipal: 1 } }, { session });
        await connection.db.collection("tenant").updateMany({}, { $unset: { memoryExtra: 1 } }, { session });
        await connection.db.collection("tenant").updateMany({}, { $unset: { memoryConnectionHash: 1 } }, { session });
        await connection.db.collection("tenant").updateMany({}, { $unset: { memoryStackId: 1 } }, { session });
        await connection.db.collection("tenant").updateMany({}, { $unset: { memoryVerifiedAt: 1 } }, { session });
        await connection.db.collection("tenant").updateMany({}, { $unset: { memoryDisconnectedAt: 1 } }, { session });
        await connection.db.collection("tenant").updateMany({}, { $unset: { memoryEmbedSource: 1 } }, { session });
        await connection.db.collection("tenant").updateMany({}, { $unset: { memoryEmbedProvider: 1 } }, { session });
        await connection.db.collection("tenant").updateMany({}, { $unset: { memoryEmbedModel: 1 } }, { session });
        await connection.db.collection("tenant").updateMany({}, { $unset: { memoryEmbedDim: 1 } }, { session });
        await connection.db.collection("memorymove").updateMany({}, { $unset: { fromProvider: 1 } }, { session });
        await connection.db.collection("memorymove").updateMany({}, { $unset: { fromBucket: 1 } }, { session });
        await connection.db.collection("memorymove").updateMany({}, { $unset: { fromLocation: 1 } }, { session });
        await connection.db.collection("memorymove").updateMany({}, { $unset: { fromPrincipal: 1 } }, { session });
        await connection.db.collection("memorymove").updateMany({}, { $unset: { fromExtra: 1 } }, { session });
        await connection.db.collection("memorymove").updateMany({}, { $unset: { toProvider: 1 } }, { session });
        await connection.db.collection("memorymove").updateMany({}, { $unset: { toBucket: 1 } }, { session });
        await connection.db.collection("memorymove").updateMany({}, { $unset: { toLocation: 1 } }, { session });
        await connection.db.collection("memorymove").updateMany({}, { $unset: { toPrincipal: 1 } }, { session });
        await connection.db.collection("memorymove").updateMany({}, { $unset: { toExtra: 1 } }, { session });
        await connection.db.collection("memorymove").updateMany({}, { $unset: { toStackId: 1 } }, { session });
        await connection.db.collection("memorymove").updateMany({}, { $unset: { toConnectionHash: 1 } }, { session });
        await connection.db.collection("memorymove").updateMany({}, { $unset: { connectTokenHash: 1 } }, { session });
        await connection.db.collection("memorymove").updateMany({}, { $unset: { connectExpiresAt: 1 } }, { session });
        await connection.db.collection("memorymove").updateMany({}, { $unset: { agentIds: 1 } }, { session });
        await connection.db.collection("memorymove").updateMany({}, { $unset: { agentIndex: 1 } }, { session });
        await Promise.resolve("memorysetting");
        await Promise.resolve("tenant.memorySettingId");
        await Promise.resolve("agent.memorySettingId");
        await Promise.resolve("memorymove.agentId");
        await Promise.resolve("memorymove.fromSettingId");
        await Promise.resolve("memorymove.toSettingId");
    },
    down: async (connection: Connection, session: ClientSession) => {
        assert.ok(connection.db);

        await connection.db
            .collection("memorymove")
            .dropIndex("agentId:1")
            .catch((err) => console.log("Index not exists: memorymove->agentId:1"));
        await connection.db
            .collection("memorysetting")
            .dropIndex("tenantId:1-settingKey:1")
            .catch((err) => console.log("Index not exists: memorysetting->tenantId:1-settingKey:1"));
        await connection.db
            .collection("memorysetting")
            .dropIndex("connectionHash:1")
            .catch((err) => console.log("Index not exists: memorysetting->connectionHash:1"));
        await connection.db.collection("memorymove").updateMany({}, { $unset: { toSettingId: 1 } }, { session });
        await connection.db.collection("memorymove").updateMany({}, { $unset: { fromSettingId: 1 } }, { session });
        await connection.db.collection("memorymove").updateMany({}, { $unset: { agentId: 1 } }, { session });
        await connection.db.collection("agent").updateMany({}, { $unset: { memorySettingId: 1 } }, { session });
        await connection.db.collection("tenant").updateMany({}, { $unset: { memorySettingId: 1 } }, { session });
        await connection.db.collection("memorysetting").drop();
        await Promise.resolve("memorymove.agentIndex");
        await Promise.resolve("memorymove.agentIds");
        await Promise.resolve("memorymove.connectExpiresAt");
        await Promise.resolve("memorymove.connectTokenHash");
        await Promise.resolve("memorymove.toConnectionHash");
        await Promise.resolve("memorymove.toStackId");
        await Promise.resolve("memorymove.toExtra");
        await Promise.resolve("memorymove.toPrincipal");
        await Promise.resolve("memorymove.toLocation");
        await Promise.resolve("memorymove.toBucket");
        await Promise.resolve("memorymove.toProvider");
        await Promise.resolve("memorymove.fromExtra");
        await Promise.resolve("memorymove.fromPrincipal");
        await Promise.resolve("memorymove.fromLocation");
        await Promise.resolve("memorymove.fromBucket");
        await Promise.resolve("memorymove.fromProvider");
        await Promise.resolve("tenant.memoryEmbedDim");
        await Promise.resolve("tenant.memoryEmbedModel");
        await Promise.resolve("tenant.memoryEmbedProvider");
        await Promise.resolve("tenant.memoryEmbedSource");
        await Promise.resolve("tenant.memoryDisconnectedAt");
        await Promise.resolve("tenant.memoryVerifiedAt");
        await Promise.resolve("tenant.memoryStackId");
        await Promise.resolve("tenant.memoryConnectionHash");
        await Promise.resolve("tenant.memoryExtra");
        await Promise.resolve("tenant.memoryPrincipal");
        await Promise.resolve("tenant.memoryLocation");
        await Promise.resolve("tenant.memoryBucket");
        await Promise.resolve("tenant.memoryProvider");
    },
};
