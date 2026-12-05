import assert from "assert";
import type { Connection, ClientSession } from "mongoose";

export default {
    up: async (connection: Connection, session: ClientSession) => {
        assert.ok(connection.db);

        await connection.db
            .collection("platformagentkey")
            .createIndex({ agentId: 1 }, { name: "agentId:1", unique: true });
        await Promise.resolve("platformagentkey");
        await Promise.resolve("tenant.litellmTeamAt");
        await Promise.resolve("tenant.manaBought");
        await Promise.resolve("tenant.manaUsed");
        await Promise.resolve("tenant.manaUsedAt");
        await Promise.resolve("aiprovider.priority");

        //-- the order of use starts as the order Settings listed them in
        const ORDER = ["ANTHROPIC", "OPENAI", "GEMINI", "LITELLM"];
        const providers = await connection.db
            .collection("aiprovider")
            .find({ priority: { $exists: false } }, { session, projection: { _id: 1, tenantId: 1, type: 1 } })
            .toArray();
        const byTenant = new Map<string, typeof providers>();
        for (const provider of providers) {
            byTenant.set(String(provider.tenantId), [...(byTenant.get(String(provider.tenantId)) || []), provider]);
        }
        for (const list of byTenant.values()) {
            const ordered = [...list].sort((a, b) => ORDER.indexOf(String(a.type)) - ORDER.indexOf(String(b.type)));
            for (const [priority, provider] of ordered.entries()) {
                await connection.db.collection("aiprovider").updateOne({ _id: provider._id }, { $set: { priority } }, { session });
            }
        }
    },
    down: async (connection: Connection, session: ClientSession) => {
        assert.ok(connection.db);

        await connection.db
            .collection("platformagentkey")
            .dropIndex("agentId:1")
            .catch((err) => console.log("Index not exists: platformagentkey->agentId:1"));
        await connection.db.collection("aiprovider").updateMany({}, { $unset: { priority: 1 } }, { session });
        await connection.db.collection("tenant").updateMany({}, { $unset: { manaUsedAt: 1 } }, { session });
        await connection.db.collection("tenant").updateMany({}, { $unset: { manaUsed: 1 } }, { session });
        await connection.db.collection("tenant").updateMany({}, { $unset: { manaBought: 1 } }, { session });
        await connection.db.collection("tenant").updateMany({}, { $unset: { litellmTeamAt: 1 } }, { session });
        await connection.db.collection("platformagentkey").drop();
    },
};
