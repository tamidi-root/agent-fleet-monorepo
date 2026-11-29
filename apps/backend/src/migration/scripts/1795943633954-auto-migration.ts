import assert from "assert";
import type { Connection, ClientSession } from "mongoose";

export default {
    up: async (connection: Connection, session: ClientSession) => {
        assert.ok(connection.db);

        await connection.db
            .collection("agentactiveperiod")
            .createIndex({ tenantId: 1, agentId: 1 }, { name: "tenantId:1-agentId:1" });
        await Promise.resolve("agentactiveperiod");

        //-- members are billed for the days they are active: one period per agent so far, from its hire date
        //-- (deactivated ones: until their last change; deleted ones: until their deletion)
        const now = Date.now();
        const agents = await connection.db
            .collection("agent")
            .find({}, { session, projection: { tenantId: 1, status: 1, createdAt: 1, lastModified: 1, deletedAt: 1 } })
            .toArray();
        const periods = agents.map((agent) => {
            const start = new Date(Number(agent.createdAt) || now);
            const end =
                agent.status === "DELETED" ? (agent.deletedAt ?? new Date(Number(agent.lastModified) || now)) : agent.status === "DEACTIVATED" ? new Date(Number(agent.lastModified) || now) : undefined;
            return { tenantId: String(agent.tenantId), agentId: String(agent._id), start, ...(end && { end }), createdAt: now, lastModified: now };
        });
        if (periods.length) {
            await connection.db.collection("agentactiveperiod").insertMany(periods, { session });
        }
    },
    down: async (connection: Connection, session: ClientSession) => {
        assert.ok(connection.db);

        await connection.db
            .collection("agentactiveperiod")
            .dropIndex("tenantId:1-agentId:1")
            .catch((err) => console.log("Index not exists: agentactiveperiod->tenantId:1-agentId:1"));
        await connection.db.collection("agentactiveperiod").drop();
    },
};
