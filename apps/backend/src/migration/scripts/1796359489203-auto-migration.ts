import assert from "assert";
import type { Connection, ClientSession } from "mongoose";

export default {
    up: async (connection: Connection, session: ClientSession) => {
        assert.ok(connection.db);

        await connection.db.collection("task").createIndex({ projectId: 1, tags: 1 }, { name: "projectId:1-tags:1" });
        await Promise.resolve("project.tags");
        await Promise.resolve("task.tags");
    },
    down: async (connection: Connection, session: ClientSession) => {
        assert.ok(connection.db);

        await connection.db
            .collection("task")
            .dropIndex("projectId:1-tags:1")
            .catch((err) => console.log("Index not exists: task->projectId:1-tags:1"));
        await connection.db.collection("task").updateMany({}, { $unset: { tags: 1 } }, { session });
        await connection.db.collection("project").updateMany({}, { $unset: { tags: 1 } }, { session });
    },
};
