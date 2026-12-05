import assert from "assert";
import type { Connection, ClientSession } from "mongoose";

export default {
    up: async (connection: Connection, session: ClientSession) => {
        assert.ok(connection.db);

        await connection.db
            .collection("agentjob")
            .createIndex({ agentId: 1, createdAt: 1 }, { name: "agentId:1-createdAt:1" });
        await Promise.resolve("agentjob");
        await Promise.resolve("agent.jobsVersion");
    },
    down: async (connection: Connection, session: ClientSession) => {
        assert.ok(connection.db);

        await connection.db
            .collection("agentjob")
            .dropIndex("agentId:1-createdAt:1")
            .catch((err) => console.log("Index not exists: agentjob->agentId:1-createdAt:1"));
        await connection.db.collection("agent").updateMany({}, { $unset: { jobsVersion: 1 } }, { session });
        await connection.db.collection("agentjob").drop();
    },
};
