import assert from "assert";
import type { Connection, ClientSession } from "mongoose";

export default {
    up: async (connection: Connection, session: ClientSession) => {
        assert.ok(connection.db);

        await Promise.resolve("tenant.invoiceName");
        await Promise.resolve("tenant.invoiceAddress");
        await Promise.resolve("tenant.invoiceTaxCode");
        await Promise.resolve("systemsetting.INVOICE_BUYER_NAME");
        await Promise.resolve("systemsetting.INVOICE_BILL_LINE");
        await Promise.resolve("systemsetting.INVOICE_MANA_LINE");
    },
    down: async (connection: Connection, session: ClientSession) => {
        assert.ok(connection.db);

        await connection.db.collection("tenant").updateMany({}, { $unset: { invoiceName: 1, invoiceAddress: 1, invoiceTaxCode: 1 } }, { session });
        await connection.db.collection("systemsetting").updateMany({}, { $unset: { INVOICE_BUYER_NAME: 1, INVOICE_BILL_LINE: 1, INVOICE_MANA_LINE: 1 } }, { session });
    },
};
