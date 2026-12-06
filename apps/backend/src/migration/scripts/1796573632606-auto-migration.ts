import assert from "assert";
import type { Connection, ClientSession } from "mongoose";

export default {
    up: async (connection: Connection, session: ClientSession) => {
        assert.ok(connection.db);

        await Promise.resolve("knowledgeitem.version");
        await Promise.resolve("knowledgeitem.state");
        await Promise.resolve("knowledgeitem.pendingSince");
        await Promise.resolve("knowledgeitem.claimedBy");
        await Promise.resolve("knowledgeitem.claimedAt");
        await Promise.resolve("knowledgeitem.claimedUntil");
        await Promise.resolve("knowledgeitem.processedBy");
        await Promise.resolve("knowledgeitem.processedAt");
        await Promise.resolve("knowledgeitem.processedVersion");
        await Promise.resolve("knowledgeitem.processedLayer");
        await Promise.resolve("knowledgeitem.failure");
        await Promise.resolve("knowledgeitem.failureLimit");
        await Promise.resolve("knowledgeitem.failures");
        await Promise.resolve("knowledgeitem.retryAt");
        await Promise.resolve("knowledgeitem.fileKey");
        await Promise.resolve("knowledgeitem.fileGroup");
        await Promise.resolve("knowledgeitem.fileSize");
        await Promise.resolve("systemsetting.KNOWLEDGE_PDF_MAX_BYTES");
        await Promise.resolve("systemsetting.KNOWLEDGE_IMAGE_MAX_BYTES");
        await Promise.resolve("systemsetting.KNOWLEDGE_TEXT_MAX_BYTES");
        await Promise.resolve("systemsetting.KNOWLEDGE_XLSX_MAX_BYTES");
        await Promise.resolve("systemsetting.KNOWLEDGE_XLSX_MAX_ROWS");
        await Promise.resolve("systemsetting.KNOWLEDGE_XLSX_MAX_COLUMNS");
    },
    down: async (connection: Connection, session: ClientSession) => {
        assert.ok(connection.db);

        await connection.db
            .collection("systemsetting")
            .updateMany({}, { $unset: { KNOWLEDGE_XLSX_MAX_COLUMNS: 1 } }, { session });
        await connection.db
            .collection("systemsetting")
            .updateMany({}, { $unset: { KNOWLEDGE_XLSX_MAX_ROWS: 1 } }, { session });
        await connection.db
            .collection("systemsetting")
            .updateMany({}, { $unset: { KNOWLEDGE_XLSX_MAX_BYTES: 1 } }, { session });
        await connection.db
            .collection("systemsetting")
            .updateMany({}, { $unset: { KNOWLEDGE_TEXT_MAX_BYTES: 1 } }, { session });
        await connection.db
            .collection("systemsetting")
            .updateMany({}, { $unset: { KNOWLEDGE_IMAGE_MAX_BYTES: 1 } }, { session });
        await connection.db
            .collection("systemsetting")
            .updateMany({}, { $unset: { KNOWLEDGE_PDF_MAX_BYTES: 1 } }, { session });
        await connection.db.collection("knowledgeitem").updateMany({}, { $unset: { fileSize: 1 } }, { session });
        await connection.db.collection("knowledgeitem").updateMany({}, { $unset: { fileGroup: 1 } }, { session });
        await connection.db.collection("knowledgeitem").updateMany({}, { $unset: { fileKey: 1 } }, { session });
        await connection.db.collection("knowledgeitem").updateMany({}, { $unset: { retryAt: 1 } }, { session });
        await connection.db.collection("knowledgeitem").updateMany({}, { $unset: { failures: 1 } }, { session });
        await connection.db.collection("knowledgeitem").updateMany({}, { $unset: { failureLimit: 1 } }, { session });
        await connection.db.collection("knowledgeitem").updateMany({}, { $unset: { failure: 1 } }, { session });
        await connection.db.collection("knowledgeitem").updateMany({}, { $unset: { processedLayer: 1 } }, { session });
        await connection.db
            .collection("knowledgeitem")
            .updateMany({}, { $unset: { processedVersion: 1 } }, { session });
        await connection.db.collection("knowledgeitem").updateMany({}, { $unset: { processedAt: 1 } }, { session });
        await connection.db.collection("knowledgeitem").updateMany({}, { $unset: { processedBy: 1 } }, { session });
        await connection.db.collection("knowledgeitem").updateMany({}, { $unset: { claimedUntil: 1 } }, { session });
        await connection.db.collection("knowledgeitem").updateMany({}, { $unset: { claimedAt: 1 } }, { session });
        await connection.db.collection("knowledgeitem").updateMany({}, { $unset: { claimedBy: 1 } }, { session });
        await connection.db.collection("knowledgeitem").updateMany({}, { $unset: { pendingSince: 1 } }, { session });
        await connection.db.collection("knowledgeitem").updateMany({}, { $unset: { state: 1 } }, { session });
        await connection.db.collection("knowledgeitem").updateMany({}, { $unset: { version: 1 } }, { session });
    },
};
