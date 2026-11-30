import assert from "assert";
import type { ClientSession, Connection } from "mongoose";

import { settingKeyOf } from "../../helpers/memory-setting";

//-- Memory settings moved from the company into MemorySetting records (design/memory-settings-plan.md): each company
//-- gets one from its current memory fields, as its default, and every agent points at it (they were set up with it).
//-- Runs before the auto migration that removes those fields. Moves of the earlier, company-wide shape are dropped.
const EMBED_LOCAL = { embedSource: "LOCAL", embedModel: "multilingual-e5-small", embedDim: 384 };

export default {
    up: async (connection: Connection, session: ClientSession) => {
        assert.ok(connection.db);
        const tenants = connection.db.collection("tenant");
        const agents = connection.db.collection("agent");
        const settings = connection.db.collection("memorysetting");
        const now = Date.now();

        const all = await tenants.find({ memorySettingId: { $exists: false } }, { session }).toArray();
        for (const tenant of all) {
            const embed =
                tenant.memoryEmbedSource === "PROVIDER" && tenant.memoryEmbedProvider && tenant.memoryEmbedModel && tenant.memoryEmbedDim
                    ? { embedSource: "PROVIDER", embedProvider: tenant.memoryEmbedProvider, embedModel: tenant.memoryEmbedModel, embedDim: tenant.memoryEmbedDim }
                    : EMBED_LOCAL;
            const storage = tenant.memoryProvider
                ? {
                      provider: tenant.memoryProvider,
                      ...(tenant.memoryBucket && { bucket: tenant.memoryBucket }),
                      ...(tenant.memoryLocation && { location: tenant.memoryLocation }),
                      ...(tenant.memoryPrincipal && { principal: tenant.memoryPrincipal }),
                      ...(tenant.memoryExtra && { extra: tenant.memoryExtra }),
                  }
                : {};
            const connected = {
                ...(tenant.memoryStackId && { stackId: tenant.memoryStackId }),
                ...(tenant.memoryConnectionHash && { connectionHash: tenant.memoryConnectionHash }),
                ...(tenant.memoryVerifiedAt && { verifiedAt: tenant.memoryVerifiedAt }),
                ...(tenant.memoryDisconnectedAt && { disconnectedAt: tenant.memoryDisconnectedAt }),
            };

            const { insertedId } = await settings.insertOne(
                { tenantId: tenant._id, settingKey: settingKeyOf({ ...storage, ...embed }), ...storage, ...connected, ...embed, createdAt: now, lastModified: now },
                { session },
            );
            const memorySettingId = String(insertedId);
            await tenants.updateOne({ _id: tenant._id }, { $set: { memorySettingId, lastModified: now } }, { session });
            await agents.updateMany({ tenantId: tenant._id }, { $set: { memorySettingId, lastModified: now } }, { session });
        }

        await connection.db.collection("memorymove").deleteMany({ agentId: { $exists: false } }, { session });
    },
    down: async () => {
        //-- the fields are restored empty by the auto migration's down; their values aren't recovered
    },
};
