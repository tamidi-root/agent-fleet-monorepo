import assert from "assert";
import type { Connection, ClientSession } from "mongoose";

export default {
    up: async (connection: Connection, session: ClientSession) => {
        assert.ok(connection.db);

        await connection.db.collection("connectorrequest").createIndex({ connectorId: 1 }, { name: "connectorId:1" });
        await connection.db
            .collection("connectorrequest")
            .createIndex({ tenantId: 1, status: 1 }, { name: "tenantId:1-status:1" });
        await connection.db.collection("agentconnection").updateMany({}, { $unset: { identity: 1 } }, { session });
        await Promise.resolve("connectorrequest");
        await Promise.resolve("connector.client");
        await Promise.resolve("connector.refresh");
        //-- the sign-in record is required: connectors made before it are not signed in (their old tokens aren't kept,
        //-- docs/connector-sign-in-plan.md §7)
        await connection.db.collection("connector").updateMany({ signInState: { $exists: false } }, { $set: { signInState: "NOT_SIGNED_IN", tokenVersion: 0 } }, { session });
        await Promise.resolve("connector.signInState");
        await Promise.resolve("connector.tokenVersion");
        await Promise.resolve("connector.tokenExpiresAt");
        await Promise.resolve("connector.tokenIssuedAt");
    },
    down: async (connection: Connection, session: ClientSession) => {
        assert.ok(connection.db);

        await connection.db
            .collection("connectorrequest")
            .dropIndex("tenantId:1-status:1")
            .catch((err) => console.log("Index not exists: connectorrequest->tenantId:1-status:1"));
        await connection.db
            .collection("connectorrequest")
            .dropIndex("connectorId:1")
            .catch((err) => console.log("Index not exists: connectorrequest->connectorId:1"));
        await connection.db.collection("connector").updateMany({}, { $unset: { tokenIssuedAt: 1 } }, { session });
        await connection.db.collection("connector").updateMany({}, { $unset: { tokenExpiresAt: 1 } }, { session });
        await connection.db.collection("connector").updateMany({}, { $unset: { tokenVersion: 1 } }, { session });
        await connection.db.collection("connector").updateMany({}, { $unset: { signInState: 1 } }, { session });
        await connection.db.collection("connector").updateMany({}, { $unset: { refresh: 1 } }, { session });
        await connection.db.collection("connector").updateMany({}, { $unset: { client: 1 } }, { session });
        await connection.db.collection("connectorrequest").drop();
        await Promise.resolve("agentconnection.identity");
    },
};
