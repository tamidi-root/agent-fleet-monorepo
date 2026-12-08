import assert from "assert";
import type { Connection, ClientSession } from "mongoose";

//-- Projects have no budget: spend was never counted per project (agents report theirs), so the budget meant nothing.
export default {
    up: async (connection: Connection, session: ClientSession) => {
        assert.ok(connection.db);

        await connection.db.collection("project").updateMany({}, { $unset: { budgetCents: 1 } }, { session });
        await connection.db.collection("project").updateMany({}, { $unset: { spendCents: 1 } }, { session });
    },
    down: async (connection: Connection, session: ClientSession) => {
        assert.ok(connection.db);

        await Promise.resolve("project.spendCents");
        await Promise.resolve("project.budgetCents");
    },
};
