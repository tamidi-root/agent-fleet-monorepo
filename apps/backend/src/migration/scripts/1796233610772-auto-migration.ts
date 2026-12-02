import assert from "assert";
import type { Connection, ClientSession } from "mongoose";

export default {
    up: async (connection: Connection, session: ClientSession) => {
        assert.ok(connection.db);

        await connection.db.collection("slackthread").createIndex({ agentId: 1 }, { name: "agentId:1" });
        await connection.db
            .collection("slackthread")
            .createIndex(
                { tenantId: 1, channel: 1, threadTs: 1, agentId: 1 },
                { name: "tenantId:1-channel:1-threadTs:1-agentId:1", unique: true },
            );
        await connection.db
            .collection("agentconnection")
            .createIndex({ connectorId: 1, account: 1 }, { name: "connectorId:1-account:1" });
        await Promise.resolve("slackthread");
        await Promise.resolve("task.slackThread");
        await Promise.resolve("agentconnection.account");
        await Promise.resolve("relaymessage.slack");
    },
    down: async (connection: Connection, session: ClientSession) => {
        assert.ok(connection.db);

        await connection.db
            .collection("agentconnection")
            .dropIndex("connectorId:1-account:1")
            .catch((err) => console.log("Index not exists: agentconnection->connectorId:1-account:1"));
        await connection.db
            .collection("slackthread")
            .dropIndex("tenantId:1-channel:1-threadTs:1-agentId:1")
            .catch((err) => console.log("Index not exists: slackthread->tenantId:1-channel:1-threadTs:1-agentId:1"));
        await connection.db
            .collection("slackthread")
            .dropIndex("agentId:1")
            .catch((err) => console.log("Index not exists: slackthread->agentId:1"));
        await connection.db.collection("relaymessage").updateMany({}, { $unset: { slack: 1 } }, { session });
        await connection.db.collection("agentconnection").updateMany({}, { $unset: { account: 1 } }, { session });
        await connection.db.collection("task").updateMany({}, { $unset: { slackThread: 1 } }, { session });
        await connection.db.collection("slackthread").drop();
    },
};
