import assert from "assert";
import type { Connection, ClientSession } from "mongoose";

export default {
    up: async (connection: Connection, session: ClientSession) => {
        assert.ok(connection.db);

        await connection.db
            .collection("manapurchase")
            .createIndex({ tenantId: 1, createdAt: -1 }, { name: "tenantId:1-createdAt:-1" });
        await connection.db
            .collection("manapurchase")
            .createIndex({ paymentRef: 1 }, { name: "paymentRef:1", unique: true });
        await Promise.resolve("manapurchase");
    },
    down: async (connection: Connection, session: ClientSession) => {
        assert.ok(connection.db);

        await connection.db
            .collection("manapurchase")
            .dropIndex("paymentRef:1")
            .catch((err) => console.log("Index not exists: manapurchase->paymentRef:1"));
        await connection.db
            .collection("manapurchase")
            .dropIndex("tenantId:1-createdAt:-1")
            .catch((err) => console.log("Index not exists: manapurchase->tenantId:1-createdAt:-1"));
        await connection.db.collection("manapurchase").drop();
    },
};
