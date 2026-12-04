import assert from "assert";
import type { Connection, ClientSession } from "mongoose";

export default {
    up: async (connection: Connection, session: ClientSession) => {
        assert.ok(connection.db);

        await connection.db
            .collection("task")
            .createIndex({ projectId: 1, createdAt: -1 }, { name: "projectId:1-createdAt:-1" });
    },
    down: async (connection: Connection, session: ClientSession) => {
        assert.ok(connection.db);

        await connection.db
            .collection("task")
            .dropIndex("projectId:1-createdAt:-1")
            .catch((err) => console.log("Index not exists: task->projectId:1-createdAt:-1"));
    },
};
