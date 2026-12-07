import assert from "assert";
import type { Connection, ClientSession } from "mongoose";

//-- Role skills become required, optional and packs (design/skill-packs-plan.md): a role's default (pre-selected) and
//-- available skills are both optional now; no role has packs yet.
export default {
    up: async (connection: Connection, session: ClientSession) => {
        assert.ok(connection.db);

        const roles = connection.db.collection("roledefault");
        for (const entry of await roles.find({}, { session }).toArray()) {
            const required: string[] = entry.requiredSkillIds || [];
            const optional = [...new Set<string>([...(entry.skillIds || []), ...(entry.availableSkillIds || [])])].filter((skillId) => !required.includes(skillId));
            await roles.updateOne({ _id: entry._id }, { $set: { optionalSkillIds: optional, packs: [] } }, { session });
        }
        await roles.updateMany({}, { $unset: { skillIds: 1 } }, { session });
        await roles.updateMany({}, { $unset: { availableSkillIds: 1 } }, { session });
    },
    down: async (connection: Connection, session: ClientSession) => {
        assert.ok(connection.db);

        const roles = connection.db.collection("roledefault");
        for (const entry of await roles.find({}, { session }).toArray()) {
            await roles.updateOne({ _id: entry._id }, { $set: { skillIds: [], availableSkillIds: entry.optionalSkillIds || [] } }, { session });
        }
        await roles.updateMany({}, { $unset: { packs: 1 } }, { session });
        await roles.updateMany({}, { $unset: { optionalSkillIds: 1 } }, { session });
    },
};
