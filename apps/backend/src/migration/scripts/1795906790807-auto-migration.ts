import assert from "assert";
import type { Connection, ClientSession } from "mongoose";

export default {
    up: async (connection: Connection, session: ClientSession) => {
        assert.ok(connection.db);

        await connection.db
            .collection("payoutaccount")
            .createIndex({ paymentBankAccountId: 1 }, { name: "paymentBankAccountId:1" });
        await connection.db
            .collection("processedevent")
            .createIndex({ eventId: 1 }, { name: "eventId:1", unique: true });
        await connection.db
            .collection("systemsetting")
            .updateMany({}, { $unset: { BILLING_PROVIDER: 1 } }, { session });
        await connection.db.collection("systemsetting").updateMany({}, { $unset: { BILLING_ACCOUNT: 1 } }, { session });
        await connection.db.collection("systemsetting").updateMany({}, { $unset: { CURRENCY: 1 } }, { session });
        await Promise.resolve("payoutaccount");
        await Promise.resolve("vatinvoiceconfig");
        await Promise.resolve("processedevent");
        await Promise.resolve("systemsetting.PAYOUT_ACCOUNT_ID");
        await Promise.resolve("systemsetting.VAT_RATE");
    },
    down: async (connection: Connection, session: ClientSession) => {
        assert.ok(connection.db);

        await connection.db
            .collection("processedevent")
            .dropIndex("eventId:1")
            .catch((err) => console.log("Index not exists: processedevent->eventId:1"));
        await connection.db
            .collection("payoutaccount")
            .dropIndex("paymentBankAccountId:1")
            .catch((err) => console.log("Index not exists: payoutaccount->paymentBankAccountId:1"));
        await connection.db.collection("systemsetting").updateMany({}, { $unset: { VAT_RATE: 1 } }, { session });
        await connection.db
            .collection("systemsetting")
            .updateMany({}, { $unset: { PAYOUT_ACCOUNT_ID: 1 } }, { session });
        await connection.db.collection("processedevent").drop();
        await connection.db.collection("vatinvoiceconfig").drop();
        await connection.db.collection("payoutaccount").drop();
        await Promise.resolve("systemsetting.CURRENCY");
        await Promise.resolve("systemsetting.BILLING_ACCOUNT");
        await Promise.resolve("systemsetting.BILLING_PROVIDER");
    },
};
