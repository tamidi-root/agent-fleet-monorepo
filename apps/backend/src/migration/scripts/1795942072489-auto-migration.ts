import assert from "assert";
import type { Connection, ClientSession } from "mongoose";

export default {
    up: async (connection: Connection, session: ClientSession) => {
        assert.ok(connection.db);

        await connection.db
            .collection("agent")
            .dropIndex("tenantId:1-email:1")
            .catch((err) => console.log("Index not exists: agent->tenantId:1-email:1"));
        await connection.db
            .collection("agent")
            .createIndex(
                { tenantId: 1, email: 1 },
                { name: "tenantId:1-email:1", unique: true, partialFilterExpression: { email: { $exists: true } } },
            );
        //-- Archive (RETIRED) is gone: archived agents become deactivated, and can be reactivated
        await connection.db.collection("agent").updateMany({ status: "RETIRED" }, { $set: { status: "DEACTIVATED" } }, { session });
        await Promise.resolve("agent.email");
        await Promise.resolve("agent.windDown");
        await Promise.resolve("agent.windDownSince");
        await Promise.resolve("agent.deletedAt");
    },
    down: async (connection: Connection, session: ClientSession) => {
        assert.ok(connection.db);

        await connection.db
            .collection("agent")
            .dropIndex("tenantId:1-email:1")
            .catch((err) => console.log("Index not exists: agent->tenantId:1-email:1"));
        await connection.db
            .collection("agent")
            .createIndex({ tenantId: 1, email: 1 }, { name: "tenantId:1-email:1", unique: true });
        await connection.db.collection("agent").updateMany({}, { $unset: { deletedAt: 1 } }, { session });
        await connection.db.collection("agent").updateMany({}, { $unset: { windDownSince: 1 } }, { session });
        await connection.db.collection("agent").updateMany({}, { $unset: { windDown: 1 } }, { session });
        await Promise.resolve("agent.email");
    },
};
