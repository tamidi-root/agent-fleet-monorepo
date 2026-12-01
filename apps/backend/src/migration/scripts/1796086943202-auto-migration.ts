import assert from "assert";
import type { Connection, ClientSession } from "mongoose";

export default {
    up: async (connection: Connection, session: ClientSession) => {
        assert.ok(connection.db);

        await connection.db.collection("taskevent").createIndex({ ref: 1 }, { name: "ref:1", unique: true });
        await connection.db
            .collection("taskevent")
            .createIndex({ taskId: 1, createdAt: 1 }, { name: "taskId:1-createdAt:1" });
        await Promise.resolve("taskevent");
        await Promise.resolve("task.level");
        await Promise.resolve("task.estimate");
        await Promise.resolve("task.reopens");
        await Promise.resolve("task.handedInAt");
        await Promise.resolve("task.fromMessageId");
    },
    down: async (connection: Connection, session: ClientSession) => {
        assert.ok(connection.db);

        await connection.db
            .collection("taskevent")
            .dropIndex("taskId:1-createdAt:1")
            .catch((err) => console.log("Index not exists: taskevent->taskId:1-createdAt:1"));
        await connection.db
            .collection("taskevent")
            .dropIndex("ref:1")
            .catch((err) => console.log("Index not exists: taskevent->ref:1"));
        await connection.db.collection("task").updateMany({}, { $unset: { fromMessageId: 1 } }, { session });
        await connection.db.collection("task").updateMany({}, { $unset: { handedInAt: 1 } }, { session });
        await connection.db.collection("task").updateMany({}, { $unset: { reopens: 1 } }, { session });
        await connection.db.collection("task").updateMany({}, { $unset: { estimate: 1 } }, { session });
        await connection.db.collection("task").updateMany({}, { $unset: { level: 1 } }, { session });
        await connection.db.collection("taskevent").drop();
    },
};
