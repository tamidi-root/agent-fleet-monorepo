import assert from "assert";
import type { ClientSession, Connection } from "mongoose";

//-- The product is called Agent Team: every system skill whose current instructions name "Agent Fleet" gets a new
//-- version that says "Agent Team", and the agents on the old version move to it.
export default {
    up: async (connection: Connection, session: ClientSession) => {
        assert.ok(connection.db);
        const now = new Date();
        const skills = await connection.db.collection("skill").find({}, { session }).toArray();
        for (const skill of skills) {
            const current = await connection.db.collection("skillversion").findOne({ skillId: skill.skillId, version: skill.currentVersion }, { session });
            if (!current || typeof current.instructions !== "string" || !current.instructions.includes("Agent Fleet")) continue;
            const version = Number(skill.currentVersion) + 1;
            await connection.db.collection("skillversion").insertOne(
                {
                    skillId: skill.skillId,
                    version,
                    status: "PUBLISHED",
                    instructions: current.instructions.replaceAll("Agent Fleet", "Agent Team"),
                    changeNote: "The product is called Agent Team.",
                    publishedAt: now,
                    createdAt: now,
                    lastModified: now,
                },
                { session },
            );
            await connection.db.collection("skill").updateOne({ skillId: skill.skillId }, { $set: { currentVersion: version, lastModified: now } }, { session });
            await connection.db
                .collection("agent")
                .updateMany({ skills: `${skill.skillId}@${skill.currentVersion}` }, { $set: { "skills.$": `${skill.skillId}@${version}`, "lastModified": now } }, { session });
        }
    },
    //-- the new versions stay; agents keep the one they are on
    down: async () => undefined,
};
