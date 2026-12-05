import assert from "assert";
import type { Connection, ClientSession } from "mongoose";

export default {
    up: async (connection: Connection, session: ClientSession) => {
        assert.ok(connection.db);

        await connection.db
            .collection("billpaymentattempt")
            .createIndex(
                { paymentRef: 1 },
                { name: "paymentRef:1", partialFilterExpression: { paymentRef: { $exists: true } } },
            );
        await connection.db
            .collection("billpaymentattempt")
            .createIndex({ billId: 1, createdAt: 1 }, { name: "billId:1-createdAt:1" });
        await connection.db.collection("tenantbill").createIndex({ periodStart: -1 }, { name: "periodStart:-1" });
        await Promise.resolve("billpaymentattempt");
    },
    down: async (connection: Connection, session: ClientSession) => {
        assert.ok(connection.db);

        await connection.db
            .collection("tenantbill")
            .dropIndex("periodStart:-1")
            .catch((err) => console.log("Index not exists: tenantbill->periodStart:-1"));
        await connection.db
            .collection("billpaymentattempt")
            .dropIndex("billId:1-createdAt:1")
            .catch((err) => console.log("Index not exists: billpaymentattempt->billId:1-createdAt:1"));
        await connection.db
            .collection("billpaymentattempt")
            .dropIndex("paymentRef:1")
            .catch((err) => console.log("Index not exists: billpaymentattempt->paymentRef:1"));
        await connection.db.collection("billpaymentattempt").drop();
    },
};
