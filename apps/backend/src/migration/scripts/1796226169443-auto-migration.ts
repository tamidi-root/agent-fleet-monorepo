import assert from "assert";
import type { Connection, ClientSession } from "mongoose";

export default {
    up: async (connection: Connection, session: ClientSession) => {
        assert.ok(connection.db);

        await connection.db.collection("inboxdelivery").createIndex({ queuedAt: 1 }, { name: "queuedAt:1" });
        await connection.db
            .collection("inboxdelivery")
            .createIndex({ agentId: 1, kind: 1, itemId: 1 }, { name: "agentId:1-kind:1-itemId:1", unique: true });
        await Promise.resolve("inboxdelivery");
        await Promise.resolve("inboxlease.deliveryId");
        await Promise.resolve("inboxlease.deliveryRound");
    },
    down: async (connection: Connection, session: ClientSession) => {
        assert.ok(connection.db);

        await connection.db
            .collection("inboxdelivery")
            .dropIndex("agentId:1-kind:1-itemId:1")
            .catch((err) => console.log("Index not exists: inboxdelivery->agentId:1-kind:1-itemId:1"));
        await connection.db
            .collection("inboxdelivery")
            .dropIndex("queuedAt:1")
            .catch((err) => console.log("Index not exists: inboxdelivery->queuedAt:1"));
        await connection.db.collection("inboxlease").updateMany({}, { $unset: { deliveryRound: 1 } }, { session });
        await connection.db.collection("inboxlease").updateMany({}, { $unset: { deliveryId: 1 } }, { session });
        await connection.db.collection("inboxdelivery").drop();
    },
};
