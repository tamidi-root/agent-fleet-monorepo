import assert from "assert";
import type { ClientSession, Connection } from "mongoose";

//-- Memory moves were logged with the moved agent as the actor (agentId). An agent that acted counts as having worked,
//-- so it could only be deactivated, never deleted, and the feed credited it with the move. The agent is what these
//-- activities are about: objectType AGENT + objectId.
const VERBS = ["started moving memory of", "cancelled moving memory of", "could not move memory of", "moved memory of"];

export default {
    up: async (connection: Connection, session: ClientSession) => {
        assert.ok(connection.db);
        const activities = connection.db.collection("activity");
        const wrong = await activities.find({ verb: { $in: VERBS }, agentId: { $exists: true } }, { session, projection: { agentId: 1 } }).toArray();

        for (const activity of wrong) {
            await activities.updateOne(
                { _id: activity._id },
                { $set: { objectType: "AGENT", objectId: String(activity.agentId) }, $unset: { agentId: 1 } },
                { session },
            );
        }
    },
    down: async () => {
        //-- nothing to restore: the agent never acted
    },
};
