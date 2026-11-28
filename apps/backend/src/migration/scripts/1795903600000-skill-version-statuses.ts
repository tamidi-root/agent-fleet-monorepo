import assert from "assert";
import type { ClientSession, Connection } from "mongoose";

//-- "Current" is no longer a version status (it is Skill.currentVersion), and publishing no longer deprecates the
//-- previous version. Earlier publishes deprecated versions automatically, so those go back to published; admins
//-- deprecate by hand from now on.
export default {
    up: async (connection: Connection, session: ClientSession) => {
        assert.ok(connection.db);
        await connection.db
            .collection("skillversion")
            .updateMany({ status: { $in: ["CURRENT", "DEPRECATED"] } }, { $set: { status: "PUBLISHED" } }, { session });
    },
    down: async (connection: Connection, session: ClientSession) => {
        assert.ok(connection.db);
        const skills = await connection.db.collection("skill").find({}, { session }).toArray();
        for (const skill of skills) {
            await connection.db
                .collection("skillversion")
                .updateMany(
                    { skillId: skill.skillId, status: "PUBLISHED" },
                    [{ $set: { status: { $cond: [{ $eq: ["$version", skill.currentVersion] }, "CURRENT", "DEPRECATED"] } } }],
                    { session },
                );
        }
    },
};
