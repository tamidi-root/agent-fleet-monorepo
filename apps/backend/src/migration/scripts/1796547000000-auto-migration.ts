import assert from "assert";
import type { Connection, ClientSession } from "mongoose";

export default {
    up: async (connection: Connection, session: ClientSession) => {
        assert.ok(connection.db);

        await Promise.resolve("tenant.invoiceName");
        await Promise.resolve("tenant.invoiceAddress");
        await Promise.resolve("tenant.invoiceTaxCode");
    },
    down: async (connection: Connection, session: ClientSession) => {
        assert.ok(connection.db);

        await connection.db.collection("tenant").updateMany({}, { $unset: { invoiceName: 1, invoiceAddress: 1, invoiceTaxCode: 1 } }, { session });
    },
};
