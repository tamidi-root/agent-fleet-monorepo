import assert from "assert";
import type { Connection, ClientSession } from "mongoose";

export default {
    up: async (connection: Connection, session: ClientSession) => {
        assert.ok(connection.db);

        await connection.db
            .collection("agentmailbox")
            .createIndex({ agentId: 1, connectorId: 1 }, { name: "agentId:1-connectorId:1", unique: true });
        await connection.db.collection("agentmailbox").createIndex({ connectorId: 1 }, { name: "connectorId:1" });
        await connection.db.collection("agentmailbox").createIndex({ tenantId: 1 }, { name: "tenantId:1" });
        await Promise.resolve("agentmailbox");
        await Promise.resolve("agentjob.state");
    },
    down: async (connection: Connection, session: ClientSession) => {
        assert.ok(connection.db);

        await connection.db
            .collection("agentmailbox")
            .dropIndex("tenantId:1")
            .catch((err) => console.log("Index not exists: agentmailbox->tenantId:1"));
        await connection.db
            .collection("agentmailbox")
            .dropIndex("connectorId:1")
            .catch((err) => console.log("Index not exists: agentmailbox->connectorId:1"));
        await connection.db
            .collection("agentmailbox")
            .dropIndex("agentId:1-connectorId:1")
            .catch((err) => console.log("Index not exists: agentmailbox->agentId:1-connectorId:1"));
        await connection.db.collection("agentjob").updateMany({}, { $unset: { state: 1 } }, { session });
        await connection.db.collection("agentmailbox").drop();
    },
};
