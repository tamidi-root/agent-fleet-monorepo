import assert from "assert";
import type { Connection, ClientSession } from "mongoose";

export default {
    up: async (connection: Connection, session: ClientSession) => {
        assert.ok(connection.db);

        await connection.db.collection("agentkey").createIndex({ keyId: 1 }, { name: "keyId:1", unique: true });
        await connection.db.collection("agentkey").createIndex({ agentId: 1 }, { name: "agentId:1" });
        await connection.db
            .collection("agentkey")
            .createIndex({ tenantId: 1, status: 1 }, { name: "tenantId:1-status:1" });
        await Promise.resolve("agentkey");
        await Promise.resolve("aiprovider.secret");
        await Promise.resolve("agent.emailSecret");
    },
    down: async (connection: Connection, session: ClientSession) => {
        assert.ok(connection.db);

        await connection.db
            .collection("agentkey")
            .dropIndex("tenantId:1-status:1")
            .catch((err) => console.log("Index not exists: agentkey->tenantId:1-status:1"));
        await connection.db
            .collection("agentkey")
            .dropIndex("agentId:1")
            .catch((err) => console.log("Index not exists: agentkey->agentId:1"));
        await connection.db
            .collection("agentkey")
            .dropIndex("keyId:1")
            .catch((err) => console.log("Index not exists: agentkey->keyId:1"));
        await connection.db.collection("agent").updateMany({}, { $unset: { emailSecret: 1 } }, { session });
        await connection.db.collection("aiprovider").updateMany({}, { $unset: { secret: 1 } }, { session });
        await connection.db.collection("agentkey").drop();
    },
};
