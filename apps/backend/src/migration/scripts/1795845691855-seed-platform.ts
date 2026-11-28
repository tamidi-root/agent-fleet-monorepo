import assert from "assert";
import type { ClientSession, Connection } from "mongoose";

import { config } from "../../config/config";
import { firstInstructions, ROLE_DEFAULTS, SKILL_CATALOG, skillKind, SYSTEM_SETTING_DEFAULTS } from "../seed";

//-- The platform admin (SystemSetting.ADMIN_EMAIL), default pricing and limits, the skill catalog at v1
//-- and the default skills per role.
export default {
    up: async (connection: Connection, session: ClientSession) => {
        assert.ok(connection.db);
        const now = new Date();
        const stamps = { createdAt: now, lastModified: now };

        const settings = connection.db.collection("systemsetting");
        if (!(await settings.findOne({}, { session }))) {
            await settings.insertOne(
                { ADMIN_EMAIL: config.SEED_ADMIN_EMAIL.toLowerCase(), ...SYSTEM_SETTING_DEFAULTS, ...stamps },
                { session },
            );
        }

        for (const [skillId, displayName, description, needs] of SKILL_CATALOG) {
            const exists = await connection.db.collection("skill").findOne({ skillId }, { session });
            if (exists) continue;

            await connection.db
                .collection("skill")
                .insertOne({ skillId, displayName, description, needs, kind: skillKind(skillId), currentVersion: 1, ...stamps }, { session });
            await connection.db.collection("skillversion").insertOne(
                {
                    skillId,
                    version: 1,
                    status: "CURRENT",
                    instructions: firstInstructions(skillId, displayName, description),
                    changeNote: "First version.",
                    publishedAt: now,
                    ...stamps,
                },
                { session },
            );
        }

        for (const [role, skillIds] of Object.entries(ROLE_DEFAULTS)) {
            await connection.db
                .collection("roledefault")
                .updateOne({ role }, { $setOnInsert: { role, skillIds, ...stamps } }, { upsert: true, session });
        }
    },
    down: async (connection: Connection, session: ClientSession) => {
        assert.ok(connection.db);
        await connection.db.collection("roledefault").deleteMany({}, { session });
        await connection.db.collection("skillversion").deleteMany({ version: 1 }, { session });
        await connection.db.collection("skill").deleteMany({}, { session });
        await connection.db.collection("systemsetting").deleteMany({}, { session });
    },
};
