import assert from "assert";
import type { ClientSession, Connection } from "mongoose";

import { ROLE_REQUIRED } from "../seed";

//-- Required skills per role moved from code (REQUIRED_SKILLS) into RoleDefault.requiredSkillIds. Roles that don't
//-- have them yet get the lists that used to be in code; a skill can't be both required and default.
export default {
    up: async (connection: Connection, session: ClientSession) => {
        assert.ok(connection.db);
        const roleDefaults = connection.db.collection("roledefault");
        const now = new Date();

        for (const [role, requiredSkillIds] of Object.entries(ROLE_REQUIRED)) {
            const record = await roleDefaults.findOne({ role }, { session });

            if (!record) {
                await roleDefaults.insertOne({ role, skillIds: [], requiredSkillIds, createdAt: now, lastModified: now }, { session });
            } else if (!Array.isArray(record.requiredSkillIds)) {
                const skillIds = (Array.isArray(record.skillIds) ? record.skillIds : []).filter((id: string) => !requiredSkillIds.includes(id));
                await roleDefaults.updateOne({ _id: record._id }, { $set: { requiredSkillIds, skillIds, lastModified: now } }, { session });
            }
        }
    },
    down: async (connection: Connection, session: ClientSession) => {
        assert.ok(connection.db);
        await connection.db.collection("roledefault").updateMany({}, { $unset: { requiredSkillIds: 1 } }, { session });
    },
};
