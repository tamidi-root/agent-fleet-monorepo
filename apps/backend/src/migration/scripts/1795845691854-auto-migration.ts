import assert from "assert";
import type { Connection, ClientSession } from "mongoose";

export default {
    up: async (connection: Connection, session: ClientSession) => {
        assert.ok(connection.db);

        await connection.db
            .collection("localetranslation")
            .createIndex({ entryId: 1, localeCode: 1 }, { name: "entryId:1-localeCode:1", unique: true });
        await connection.db.collection("user").createIndex({ email: 1 }, { name: "email:1" });
        await connection.db.collection("user").createIndex({ userId: 1 }, { name: "userId:1", unique: true });
        await connection.db
            .collection("tenant")
            .createIndex({ emailDomain: 1 }, { name: "emailDomain:1", unique: true });
        await connection.db.collection("tenant").createIndex({ slug: 1 }, { name: "slug:1", unique: true });
        await connection.db
            .collection("tenantmember")
            .createIndex({ tenantId: 1, userId: 1 }, { name: "tenantId:1-userId:1", unique: true });
        await connection.db.collection("tenantmember").createIndex({ userId: 1 }, { name: "userId:1" });
        await connection.db.collection("skill").createIndex({ skillId: 1 }, { name: "skillId:1", unique: true });
        await connection.db
            .collection("skillversion")
            .createIndex({ skillId: 1, version: 1 }, { name: "skillId:1-version:1", unique: true });
        await connection.db.collection("roledefault").createIndex({ role: 1 }, { name: "role:1", unique: true });
        await connection.db.collection("computer").createIndex({ tenantId: 1 }, { name: "tenantId:1" });
        await connection.db
            .collection("agent")
            .createIndex({ tenantId: 1, email: 1 }, { name: "tenantId:1-email:1", unique: true });
        await connection.db.collection("agent").createIndex({ tenantId: 1 }, { name: "tenantId:1" });
        await connection.db
            .collection("project")
            .createIndex({ tenantId: 1, slug: 1 }, { name: "tenantId:1-slug:1", unique: true });
        await connection.db.collection("project").createIndex({ tenantId: 1 }, { name: "tenantId:1" });
        await connection.db.collection("projectchannel").createIndex({ projectId: 1 }, { name: "projectId:1" });
        await connection.db.collection("knowledgeitem").createIndex({ projectId: 1 }, { name: "projectId:1" });
        await connection.db
            .collection("aiprovider")
            .createIndex({ tenantId: 1, type: 1 }, { name: "tenantId:1-type:1", unique: true });
        await connection.db
            .collection("activity")
            .createIndex({ tenantId: 1, createdAt: -1 }, { name: "tenantId:1-createdAt:-1" });
        await connection.db
            .collection("attention")
            .createIndex({ tenantId: 1, state: 1 }, { name: "tenantId:1-state:1" });
        await connection.db
            .collection("googleidentity")
            .createIndex({ googleId: 1 }, { name: "googleId:1", unique: true });
        await Promise.resolve("localeentry");
        await Promise.resolve("localetranslation");
        await Promise.resolve("user");
        await Promise.resolve("tenant");
        await Promise.resolve("tenantmember");
        await Promise.resolve("systemsetting");
        await Promise.resolve("skill");
        await Promise.resolve("skillversion");
        await Promise.resolve("roledefault");
        await Promise.resolve("computer");
        await Promise.resolve("agent");
        await Promise.resolve("project");
        await Promise.resolve("projectchannel");
        await Promise.resolve("knowledgeitem");
        await Promise.resolve("aiprovider");
        await Promise.resolve("activity");
        await Promise.resolve("attention");
        await Promise.resolve("googleidentity");
        await Promise.resolve("signingkey");
    },
    down: async (connection: Connection, session: ClientSession) => {
        assert.ok(connection.db);

        await connection.db
            .collection("googleidentity")
            .dropIndex("googleId:1")
            .catch((err) => console.log("Index not exists: googleidentity->googleId:1"));
        await connection.db
            .collection("attention")
            .dropIndex("tenantId:1-state:1")
            .catch((err) => console.log("Index not exists: attention->tenantId:1-state:1"));
        await connection.db
            .collection("activity")
            .dropIndex("tenantId:1-createdAt:-1")
            .catch((err) => console.log("Index not exists: activity->tenantId:1-createdAt:-1"));
        await connection.db
            .collection("aiprovider")
            .dropIndex("tenantId:1-type:1")
            .catch((err) => console.log("Index not exists: aiprovider->tenantId:1-type:1"));
        await connection.db
            .collection("knowledgeitem")
            .dropIndex("projectId:1")
            .catch((err) => console.log("Index not exists: knowledgeitem->projectId:1"));
        await connection.db
            .collection("projectchannel")
            .dropIndex("projectId:1")
            .catch((err) => console.log("Index not exists: projectchannel->projectId:1"));
        await connection.db
            .collection("project")
            .dropIndex("tenantId:1")
            .catch((err) => console.log("Index not exists: project->tenantId:1"));
        await connection.db
            .collection("project")
            .dropIndex("tenantId:1-slug:1")
            .catch((err) => console.log("Index not exists: project->tenantId:1-slug:1"));
        await connection.db
            .collection("agent")
            .dropIndex("tenantId:1")
            .catch((err) => console.log("Index not exists: agent->tenantId:1"));
        await connection.db
            .collection("agent")
            .dropIndex("tenantId:1-email:1")
            .catch((err) => console.log("Index not exists: agent->tenantId:1-email:1"));
        await connection.db
            .collection("computer")
            .dropIndex("tenantId:1")
            .catch((err) => console.log("Index not exists: computer->tenantId:1"));
        await connection.db
            .collection("roledefault")
            .dropIndex("role:1")
            .catch((err) => console.log("Index not exists: roledefault->role:1"));
        await connection.db
            .collection("skillversion")
            .dropIndex("skillId:1-version:1")
            .catch((err) => console.log("Index not exists: skillversion->skillId:1-version:1"));
        await connection.db
            .collection("skill")
            .dropIndex("skillId:1")
            .catch((err) => console.log("Index not exists: skill->skillId:1"));
        await connection.db
            .collection("tenantmember")
            .dropIndex("userId:1")
            .catch((err) => console.log("Index not exists: tenantmember->userId:1"));
        await connection.db
            .collection("tenantmember")
            .dropIndex("tenantId:1-userId:1")
            .catch((err) => console.log("Index not exists: tenantmember->tenantId:1-userId:1"));
        await connection.db
            .collection("tenant")
            .dropIndex("slug:1")
            .catch((err) => console.log("Index not exists: tenant->slug:1"));
        await connection.db
            .collection("tenant")
            .dropIndex("emailDomain:1")
            .catch((err) => console.log("Index not exists: tenant->emailDomain:1"));
        await connection.db
            .collection("user")
            .dropIndex("userId:1")
            .catch((err) => console.log("Index not exists: user->userId:1"));
        await connection.db
            .collection("user")
            .dropIndex("email:1")
            .catch((err) => console.log("Index not exists: user->email:1"));
        await connection.db
            .collection("localetranslation")
            .dropIndex("entryId:1-localeCode:1")
            .catch((err) => console.log("Index not exists: localetranslation->entryId:1-localeCode:1"));
        await connection.db.collection("signingkey").drop();
        await connection.db.collection("googleidentity").drop();
        await connection.db.collection("attention").drop();
        await connection.db.collection("activity").drop();
        await connection.db.collection("aiprovider").drop();
        await connection.db.collection("knowledgeitem").drop();
        await connection.db.collection("projectchannel").drop();
        await connection.db.collection("project").drop();
        await connection.db.collection("agent").drop();
        await connection.db.collection("computer").drop();
        await connection.db.collection("roledefault").drop();
        await connection.db.collection("skillversion").drop();
        await connection.db.collection("skill").drop();
        await connection.db.collection("systemsetting").drop();
        await connection.db.collection("tenantmember").drop();
        await connection.db.collection("tenant").drop();
        await connection.db.collection("user").drop();
        await connection.db.collection("localetranslation").drop();
        await connection.db.collection("localeentry").drop();
    },
};
