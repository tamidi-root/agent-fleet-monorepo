import assert from "assert";
import type { Connection, ClientSession } from "mongoose";

export default {
    up: async (connection: Connection, session: ClientSession) => {
        assert.ok(connection.db);

        await connection.db.collection("tenantkey").createIndex({ tenantId: 1 }, { name: "tenantId:1", unique: true });
        //-- content stored in the clear before envelopes is removed, not encrypted: the platform can't encrypt for the
        //-- tenant key (staging was emptied of companies first; this only cleans local data)
        await connection.db.collection("project").updateMany({ goal: { $type: "string" } }, { $unset: { goal: 1 } }, { session });
        await connection.db.collection("knowledgeitem").deleteMany({ content: { $exists: false } }, { session });
        await connection.db.collection("projectchannel").deleteMany({ "channelConfiguration.v": { $exists: false } }, { session });
        await connection.db.collection("project").updateMany({}, { $unset: { repo: 1 } }, { session });
        await connection.db.collection("knowledgeitem").updateMany({}, { $unset: { name: 1 } }, { session });
        await connection.db.collection("knowledgeitem").updateMany({}, { $unset: { detail: 1 } }, { session });
        await Promise.resolve("tenantkey");
        await Promise.resolve("project.goal");
        await Promise.resolve("knowledgeitem.content");
    },
    down: async (connection: Connection, session: ClientSession) => {
        assert.ok(connection.db);

        await connection.db
            .collection("tenantkey")
            .dropIndex("tenantId:1")
            .catch((err) => console.log("Index not exists: tenantkey->tenantId:1"));
        await connection.db.collection("knowledgeitem").updateMany({}, { $unset: { content: 1 } }, { session });
        await Promise.resolve("project.goal");
        await connection.db.collection("tenantkey").drop();
        await Promise.resolve("knowledgeitem.detail");
        await Promise.resolve("knowledgeitem.name");
        await Promise.resolve("project.repo");
    },
};
