import assert from "assert";
import type { Connection, ClientSession } from "mongoose";

export default {
    up: async (connection: Connection, session: ClientSession) => {
        assert.ok(connection.db);

        await connection.db
            .collection("tenant")
            .dropIndex("slug:1")
            .catch((err) => console.log("Index not exists: tenant->slug:1"));
        await connection.db
            .collection("project")
            .dropIndex("tenantId:1-slug:1")
            .catch((err) => console.log("Index not exists: project->tenantId:1-slug:1"));
        await connection.db.collection("tenant").updateMany({}, { $unset: { slug: 1 } }, { session });
        await connection.db.collection("skill").updateMany({}, { $unset: { kind: 1 } }, { session });
        await connection.db.collection("project").updateMany({}, { $unset: { slug: 1 } }, { session });
        await Promise.resolve("roledefault.requiredSkillIds");
        await Promise.resolve("agent.avatar");
    },
    down: async (connection: Connection, session: ClientSession) => {
        assert.ok(connection.db);

        await connection.db
            .collection("project")
            .createIndex({ tenantId: 1, slug: 1 }, { name: "tenantId:1-slug:1", unique: true });
        await connection.db.collection("tenant").createIndex({ slug: 1 }, { name: "slug:1", unique: true });
        await connection.db.collection("agent").updateMany({}, { $unset: { avatar: 1 } }, { session });
        await connection.db.collection("roledefault").updateMany({}, { $unset: { requiredSkillIds: 1 } }, { session });
        await Promise.resolve("project.slug");
        await Promise.resolve("skill.kind");
        await Promise.resolve("tenant.slug");
    },
};
