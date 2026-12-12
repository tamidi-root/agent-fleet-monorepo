import assert from "assert";
import type { Connection, ClientSession } from "mongoose";

export default {
    up: async (connection: Connection, session: ClientSession) => {
        assert.ok(connection.db);

        await connection.db
            .collection("projectsecret")
            .createIndex({ projectId: 1, name: 1 }, { name: "projectId:1-name:1", unique: true });
        await connection.db.collection("projectsecret").createIndex({ tenantId: 1 }, { name: "tenantId:1" });
        await Promise.resolve("projectsecret");
    },
    down: async (connection: Connection, session: ClientSession) => {
        assert.ok(connection.db);

        await connection.db
            .collection("projectsecret")
            .dropIndex("tenantId:1")
            .catch((err) => console.log("Index not exists: projectsecret->tenantId:1"));
        await connection.db
            .collection("projectsecret")
            .dropIndex("projectId:1-name:1")
            .catch((err) => console.log("Index not exists: projectsecret->projectId:1-name:1"));
        await connection.db.collection("projectsecret").drop();
    },
};
