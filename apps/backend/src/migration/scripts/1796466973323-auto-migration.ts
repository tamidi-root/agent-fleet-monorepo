import assert from "assert";
import type { Connection, ClientSession } from "mongoose";

export default {
    up: async (connection: Connection, session: ClientSession) => {
        assert.ok(connection.db);

        await connection.db.collection("tenantbill").createIndex({ status: 1, dueAt: 1 }, { name: "status:1-dueAt:1" });
        await connection.db
            .collection("tenantbill")
            .createIndex(
                { paymentRef: 1 },
                { name: "paymentRef:1", unique: true, partialFilterExpression: { paymentRef: { $exists: true } } },
            );
        await connection.db
            .collection("tenantbill")
            .createIndex({ tenantId: 1, periodStart: 1 }, { name: "tenantId:1-periodStart:1", unique: true });
        await connection.db
            .collection("aiusageday")
            .createIndex(
                { tenantId: 1, day: 1, agentId: 1, part: 1 },
                { name: "tenantId:1-day:1-agentId:1-part:1", unique: true },
            );
        await connection.db.collection("platformmodel").createIndex({ model: 1 }, { name: "model:1", unique: true });
        await connection.db.collection("markupchange").createIndex({ createdAt: -1 }, { name: "createdAt:-1" });
        await connection.db.collection("issuedinvoice").createIndex({ status: 1 }, { name: "status:1" });
        await connection.db.collection("issuedinvoice").createIndex({ refId: 1 }, { name: "refId:1", unique: true });
        await Promise.resolve("tenantbill");
        await Promise.resolve("aiusageday");
        await Promise.resolve("platformmodel");
        await Promise.resolve("markupchange");
        await Promise.resolve("issuedinvoice");
        await Promise.resolve("tenant.restrictedAt");
        await Promise.resolve("systemsetting.MANA_MARKUP_PCT");
        await Promise.resolve("systemsetting.MANA_MARKUP_ANTHROPIC_PCT");
        await Promise.resolve("systemsetting.MANA_MARKUP_OPENAI_PCT");
        await Promise.resolve("systemsetting.MANA_MARKUP_GEMINI_PCT");

        //-- the Platform tokens launch catalog (the admin adds or removes models later)
        const LAUNCH = [
            { model: "claude-opus-5-5", kind: "CHAT" },
            { model: "claude-sonnet-5-5", kind: "CHAT" },
            { model: "claude-haiku-5-5", kind: "CHAT" },
            { model: "text-embedding-3-small", kind: "EMBEDDING" },
        ];
        for (const [index, item] of LAUNCH.entries()) {
            //-- one ms apart, so the catalog keeps this order
            const at = Date.now() + index;
            await connection.db
                .collection("platformmodel")
                .updateOne({ model: item.model }, { $setOnInsert: { ...item, createdAt: at, lastModified: at } }, { upsert: true, session });
        }
    },
    down: async (connection: Connection, session: ClientSession) => {
        assert.ok(connection.db);

        await connection.db
            .collection("issuedinvoice")
            .dropIndex("refId:1")
            .catch((err) => console.log("Index not exists: issuedinvoice->refId:1"));
        await connection.db
            .collection("issuedinvoice")
            .dropIndex("status:1")
            .catch((err) => console.log("Index not exists: issuedinvoice->status:1"));
        await connection.db
            .collection("markupchange")
            .dropIndex("createdAt:-1")
            .catch((err) => console.log("Index not exists: markupchange->createdAt:-1"));
        await connection.db
            .collection("platformmodel")
            .dropIndex("model:1")
            .catch((err) => console.log("Index not exists: platformmodel->model:1"));
        await connection.db
            .collection("aiusageday")
            .dropIndex("tenantId:1-day:1-agentId:1-part:1")
            .catch((err) => console.log("Index not exists: aiusageday->tenantId:1-day:1-agentId:1-part:1"));
        await connection.db
            .collection("tenantbill")
            .dropIndex("tenantId:1-periodStart:1")
            .catch((err) => console.log("Index not exists: tenantbill->tenantId:1-periodStart:1"));
        await connection.db
            .collection("tenantbill")
            .dropIndex("paymentRef:1")
            .catch((err) => console.log("Index not exists: tenantbill->paymentRef:1"));
        await connection.db
            .collection("tenantbill")
            .dropIndex("status:1-dueAt:1")
            .catch((err) => console.log("Index not exists: tenantbill->status:1-dueAt:1"));
        await connection.db
            .collection("systemsetting")
            .updateMany({}, { $unset: { MANA_MARKUP_GEMINI_PCT: 1 } }, { session });
        await connection.db
            .collection("systemsetting")
            .updateMany({}, { $unset: { MANA_MARKUP_OPENAI_PCT: 1 } }, { session });
        await connection.db
            .collection("systemsetting")
            .updateMany({}, { $unset: { MANA_MARKUP_ANTHROPIC_PCT: 1 } }, { session });
        await connection.db.collection("systemsetting").updateMany({}, { $unset: { MANA_MARKUP_PCT: 1 } }, { session });
        await connection.db.collection("tenant").updateMany({}, { $unset: { restrictedAt: 1 } }, { session });
        await connection.db.collection("issuedinvoice").drop();
        await connection.db.collection("markupchange").drop();
        await connection.db.collection("platformmodel").drop();
        await connection.db.collection("aiusageday").drop();
        await connection.db.collection("tenantbill").drop();
    },
};
