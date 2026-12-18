import assert from "assert";
import type { Connection, ClientSession } from "mongoose";

//-- Every agent of a role has the same platform skills, set by the platform admin; the tenant owner gives company
//-- skills only. A role's list becomes its required skills plus the skills of its suggested packs; packs go. Every
//-- agent's platform skills become its role's list: skills it keeps keep their pinned version, new ones are pinned at
//-- the current version, its company skills stay.
export default {
    up: async (connection: Connection, session: ClientSession) => {
        assert.ok(connection.db);

        const roles = connection.db.collection("roledefault");
        //-- read outside the transaction: the collection is dropped at the end, which would abort a transaction that read it
        const packs = await connection.db.collection("skillpack").find({}).toArray();
        const skills = await connection.db.collection("skill").find({}, { projection: { skillId: 1, tenantId: 1, currentVersion: 1, removed: 1 }, session }).toArray();
        const published = new Map(skills.filter((skill) => !skill.tenantId && !skill.removed && skill.currentVersion).map((skill) => [String(skill.skillId), Number(skill.currentVersion)]));
        const company = new Set(skills.filter((skill) => skill.tenantId).map((skill) => String(skill.skillId)));
        const now = Date.now();

        const listOf = new Map<string, string[]>();
        for (const entry of await roles.find({}, { session }).toArray()) {
            const suggested: string[] = Array.isArray(entry.suggestedPackIds) ? entry.suggestedPackIds.map(String) : [];
            const fromPacks = packs.filter((pack) => suggested.includes(String(pack._id))).flatMap((pack) => (Array.isArray(pack.skillIds) ? pack.skillIds : []));
            const list = [...new Set([...(Array.isArray(entry.requiredSkillIds) ? entry.requiredSkillIds : []), ...fromPacks].map(String))].filter((skillId) => published.has(skillId));
            listOf.set(String(entry.role), list);
            await roles.updateOne({ _id: entry._id }, { $set: { requiredSkillIds: list, lastModified: now } }, { session });
        }

        const agents = connection.db.collection("agent");
        for (const agent of await agents.find({ status: { $ne: "DELETED" } }, { projection: { role: 1, skills: 1 }, session }).toArray()) {
            const list = listOf.get(String(agent.role)) || [];
            const current: string[] = Array.isArray(agent.skills) ? agent.skills.map(String) : [];
            const idOf = (ref: string) => (ref.lastIndexOf("@") < 0 ? ref : ref.slice(0, ref.lastIndexOf("@")));
            const kept = current.filter((ref) => company.has(idOf(ref)) || list.includes(idOf(ref)));
            const has = new Set(kept.map(idOf));
            const next = [...kept, ...list.filter((skillId) => !has.has(skillId)).map((skillId) => `${skillId}@${published.get(skillId) || 1}`)];
            if (next.length !== current.length || next.some((ref, at) => ref !== current[at])) {
                await agents.updateOne({ _id: agent._id }, { $set: { skills: next } }, { session });
            }
        }

        await connection.db.collection("skillpack").drop();
        await roles.updateMany({}, { $unset: { suggestedPackIds: 1 } }, { session });
    },
    down: async (connection: Connection, session: ClientSession) => {
        assert.ok(connection.db);

        await Promise.resolve("roledefault.suggestedPackIds");
        await Promise.resolve("skillpack");
    },
};
