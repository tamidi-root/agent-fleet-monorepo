import assert from "assert";
import type { Connection, ClientSession } from "mongoose";

export default {
    up: async (connection: Connection, session: ClientSession) => {
        assert.ok(connection.db);

        await connection.db.collection("projectchannel").updateMany({}, { $unset: { type: 1 } }, { session });
        await connection.db.collection("projectchannel").updateMany({}, { $unset: { space: 1 } }, { session });
        await connection.db.collection("projectchannel").updateMany({}, { $unset: { target: 1 } }, { session });
        await connection.db.collection("projectchannel").updateMany({}, { $unset: { branch: 1 } }, { session });
        await connection.db
            .collection("projectchannel")
            .updateMany({}, { $unset: { createIfMissing: 1 } }, { session });
        await connection.db.collection("projectchannel").updateMany({}, { $unset: { inviteAgents: 1 } }, { session });
        await connection.db.collection("projectchannel").updateMany({}, { $unset: { requireReview: 1 } }, { session });
        await connection.db.collection("projectchannel").updateMany({}, { $unset: { azureProject: 1 } }, { session });
        await connection.db.collection("projectchannel").updateMany({}, { $unset: { syncWorkItems: 1 } }, { session });
        await Promise.resolve("projectchannel.channelType");
        await Promise.resolve("projectchannel.channelConfiguration");
    },
    down: async (connection: Connection, session: ClientSession) => {
        assert.ok(connection.db);

        await connection.db
            .collection("projectchannel")
            .updateMany({}, { $unset: { channelConfiguration: 1 } }, { session });
        await connection.db.collection("projectchannel").updateMany({}, { $unset: { channelType: 1 } }, { session });
        await Promise.resolve("projectchannel.syncWorkItems");
        await Promise.resolve("projectchannel.azureProject");
        await Promise.resolve("projectchannel.requireReview");
        await Promise.resolve("projectchannel.inviteAgents");
        await Promise.resolve("projectchannel.createIfMissing");
        await Promise.resolve("projectchannel.branch");
        await Promise.resolve("projectchannel.target");
        await Promise.resolve("projectchannel.space");
        await Promise.resolve("projectchannel.type");
    },
};
