import assert from "assert";
import type { ClientSession, Connection } from "mongoose";

//-- Slack and Lark leave the company's connectors (design/chat-socket-plan.md §9.1, decided 2026-12-05: removed at
//-- once, no transition): each agent gets its own app on its page instead. Their connectors, the agents' connections
//-- to them and the projects' settings for them are removed; agents are off Slack and Lark until the tenant owner
//-- sets up each agent's app.
export default {
    up: async (connection: Connection, session: ClientSession) => {
        assert.ok(connection.db);
        const connectors = await connection.db
            .collection("connector")
            .find({ kind: { $in: ["SLACK", "LARK"] } }, { session, projection: { _id: 1 } })
            .toArray();
        //-- references are stored as ObjectIds
        const ids = connectors.map((connector) => connector._id);
        if (!ids.length) return;
        await connection.db.collection("agentconnection").deleteMany({ connectorId: { $in: ids } }, { session });
        await connection.db.collection("projectconnector").deleteMany({ connectorId: { $in: ids } }, { session });
        await connection.db.collection("connector").deleteMany({ kind: { $in: ["SLACK", "LARK"] } }, { session });
    },
    down: async () => {
        //-- the removed connectors held sealed credentials only their owner could write again
    },
};
