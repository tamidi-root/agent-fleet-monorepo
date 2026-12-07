import assert from "assert";
import type { ClientSession, Connection } from "mongoose";

//-- Skill packs become their own records (skillpack); a role keeps its required skills and suggests packs. Each
//-- role's packs move over (packs of the same name, any case, become one) and become that role's suggested packs.
//-- Optional skills go: every published skill can be added to any role.
export default {
    up: async (connection: Connection, session: ClientSession) => {
        assert.ok(connection.db);

        const roles = connection.db.collection("roledefault");
        const packs = connection.db.collection("skillpack");
        const now = Date.now();
        for (const entry of await roles.find({}, { session }).toArray()) {
            const suggestedPackIds: string[] = [];
            for (const pack of Array.isArray(entry.packs) ? entry.packs : []) {
                const name = String(pack?.name || "").trim();
                if (!name) {
                    continue;
                }
                const skillIds: string[] = Array.isArray(pack.skillIds) ? pack.skillIds : [];
                const same = (await packs.find({}, { session }).toArray()).find((record) => String(record.name).toLowerCase() === name.toLowerCase());
                if (same) {
                    await packs.updateOne({ _id: same._id }, { $addToSet: { skillIds: { $each: skillIds } }, $set: { lastModified: now } }, { session });
                    suggestedPackIds.push(String(same._id));
                } else {
                    const created = await packs.insertOne({ name, ...(pack.description && { description: pack.description }), skillIds: [...new Set(skillIds)], createdAt: now, lastModified: now }, { session });
                    suggestedPackIds.push(String(created.insertedId));
                }
            }
            await roles.updateOne({ _id: entry._id }, { $set: { suggestedPackIds: [...new Set(suggestedPackIds)], lastModified: now } }, { session });
        }
        await roles.updateMany({}, { $unset: { optionalSkillIds: 1 } }, { session });
        await roles.updateMany({}, { $unset: { packs: 1 } }, { session });
        await Promise.resolve("skillpack");
        await Promise.resolve("roledefault.suggestedPackIds");
    },
    down: async (connection: Connection, session: ClientSession) => {
        assert.ok(connection.db);

        await connection.db.collection("roledefault").updateMany({}, { $unset: { suggestedPackIds: 1 } }, { session });
        await connection.db.collection("skillpack").drop();
        await Promise.resolve("roledefault.packs");
        await Promise.resolve("roledefault.optionalSkillIds");
    },
};
