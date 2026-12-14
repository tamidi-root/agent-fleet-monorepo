import assert from "assert";
import type { Connection, ClientSession } from "mongoose";

export default {
    up: async (connection: Connection, session: ClientSession) => {
        assert.ok(connection.db);

        //-- threads that already have a tag start from it (the last agent a person mentioned there); the others stay on the PM
        const projects = connection.db.collection("project");
        for await (const project of projects.find({}, { projection: { _id: 1 }, session })) {
            const last = await connection.db
                .collection("relaymessage")
                .find({ threadKey: `team:${project._id}`, fromUserId: { $exists: true }, "mentionAgentIds.0": { $exists: true } }, { projection: { mentionAgentIds: 1 }, sort: { createdAt: -1 }, limit: 1, session })
                .next();
            const tagged = last?.mentionAgentIds?.at(-1);
            if (tagged) await projects.updateOne({ _id: project._id }, { $set: { teamLastTaggedId: tagged } }, { session });
        }
        await Promise.resolve("project.teamLastTaggedId");
    },
    down: async (connection: Connection, session: ClientSession) => {
        assert.ok(connection.db);

        await connection.db.collection("project").updateMany({}, { $unset: { teamLastTaggedId: 1 } }, { session });
    },
};
