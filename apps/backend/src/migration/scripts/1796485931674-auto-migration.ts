import assert from "assert";
import type { Connection, ClientSession } from "mongoose";

export default {
    up: async (connection: Connection, session: ClientSession) => {
        assert.ok(connection.db);

        await connection.db
            .collection("agentconnection")
            .dropIndex("connectorId:1-account:1")
            .catch((err) => console.log("Index not exists: agentconnection->connectorId:1-account:1"));
        await connection.db.collection("agentchannel").createIndex({ ref: 1 }, { name: "ref:1", unique: true });
        await connection.db.collection("agentchannel").createIndex({ agentId: 1 }, { name: "agentId:1" });
        await connection.db.collection("agentchannel").createIndex({ tenantId: 1 }, { name: "tenantId:1" });
        await connection.db.collection("agentconnection").updateMany({}, { $unset: { account: 1 } }, { session });
        await Promise.resolve("agentchannel");
    },
    down: async (connection: Connection, session: ClientSession) => {
        assert.ok(connection.db);

        await connection.db
            .collection("agentchannel")
            .dropIndex("tenantId:1")
            .catch((err) => console.log("Index not exists: agentchannel->tenantId:1"));
        await connection.db
            .collection("agentchannel")
            .dropIndex("agentId:1")
            .catch((err) => console.log("Index not exists: agentchannel->agentId:1"));
        await connection.db
            .collection("agentchannel")
            .dropIndex("ref:1")
            .catch((err) => console.log("Index not exists: agentchannel->ref:1"));
        await connection.db
            .collection("agentconnection")
            .createIndex({ connectorId: 1, account: 1 }, { name: "connectorId:1-account:1" });
        await connection.db.collection("agentchannel").drop();
        await Promise.resolve("agentconnection.account");
    },
};
