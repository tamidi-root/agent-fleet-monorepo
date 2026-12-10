import assert from "assert";
import type { Connection, ClientSession } from "mongoose";

export default {
    up: async (connection: Connection, session: ClientSession) => {
        assert.ok(connection.db);

        await connection.db
            .collection("systemsetting")
            .updateMany({}, { $unset: { PRICE_PER_COMPUTER_CENTS: 1 } }, { session });
        await connection.db.collection("tenantbill").updateMany({}, { $unset: { computers: 1 } }, { session });
        await connection.db.collection("tenantbill").updateMany({}, { $unset: { computerDays: 1 } }, { session });
        await connection.db.collection("tenantbill").updateMany({}, { $unset: { computerCents: 1 } }, { session });
    },
    down: async (connection: Connection, session: ClientSession) => {
        assert.ok(connection.db);

        await Promise.resolve("tenantbill.computerCents");
        await Promise.resolve("tenantbill.computerDays");
        await Promise.resolve("tenantbill.computers");
        await Promise.resolve("systemsetting.PRICE_PER_COMPUTER_CENTS");
    },
};
