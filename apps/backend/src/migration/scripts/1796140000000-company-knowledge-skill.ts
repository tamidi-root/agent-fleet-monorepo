import assert from "assert";
import type { ClientSession, Connection } from "mongoose";

import { Role } from "common";

//-- The secretary keeps the company's picture (design/agent-runtime-plan.md §8): she reads every project and the
//-- company's knowledge, answers from them, and keeps knowledge others read. A system skill, required for the role.
const SKILL_ID = "company-knowledge";
const INSTRUCTIONS = `## You know the whole company

As the secretary you read every project of the company (its goal, its team, the connectors it uses, its knowledge) and
the company's own knowledge. They are in your memory (project and document entries: search them with memory_search)
and, in a work run, readable in full with knowledge_read.

- When the owner asks about the company, a project, who works on what, or what was decided, answer from what you know:
  the projects by name and goal, who is on them, the knowledge they have. Never say you don't know a project before
  searching your memory and the knowledge.
- If something isn't in any project or knowledge, say so plainly and offer to find out or to write it down.

## Keeping knowledge

- What people (the owner, other agents) should read and reuse is knowledge, not a private memory. Company-wide (how
  things are done, policies, contacts, decisions for everyone) goes into company knowledge; about one project, into
  that project's knowledge. Write it with knowledge_write in a work run.
- Kinds: GUIDELINE (rules, how to do things), REFERENCE (facts, contacts, specs, links), ASSET (files, designs, brand).
- One item per topic with a clear name. Update the existing item rather than adding a near-copy, and tell the owner
  what you changed when they asked for it.
- Never put passwords, tokens or keys in knowledge.

## Connectors

You see every connector and which projects use it. You use only those your role is allowed (they are your tools in a
work run); for the others, say which project uses it and who can.`;

export default {
    up: async (connection: Connection, session: ClientSession) => {
        assert.ok(connection.db);
        const now = new Date();
        if (!(await connection.db.collection("skill").findOne({ skillId: SKILL_ID }, { session }))) {
            await connection.db
                .collection("skill")
                .insertOne(
                    { skillId: SKILL_ID, displayName: "Company knowledge", description: "Knows every project and the company's knowledge; answers from them and keeps knowledge others read.", needs: [], currentVersion: 1, createdAt: now, lastModified: now },
                    { session },
                );
            await connection.db
                .collection("skillversion")
                .insertOne({ skillId: SKILL_ID, version: 1, status: "PUBLISHED", instructions: INSTRUCTIONS, changeNote: "First version.", publishedAt: now, createdAt: now, lastModified: now }, { session });
        }
        await connection.db
            .collection("roledefault")
            .updateOne({ role: Role.SECRETARY }, { $addToSet: { requiredSkillIds: SKILL_ID, skillIds: SKILL_ID }, $set: { lastModified: now } }, { session });
        //-- the secretaries already hired get it too
        const pin = `${SKILL_ID}@1`;
        await connection.db
            .collection<{ skills: string[] }>("agent")
            .updateMany({ role: Role.SECRETARY, status: { $ne: "DELETED" }, skills: { $ne: pin } }, { $addToSet: { skills: pin }, $set: { lastModified: now } }, { session });
    },
    down: async (connection: Connection, session: ClientSession) => {
        assert.ok(connection.db);
        await connection.db.collection<{ requiredSkillIds: string[]; skillIds: string[] }>("roledefault").updateMany({}, { $pull: { requiredSkillIds: SKILL_ID, skillIds: SKILL_ID } }, { session });
        await connection.db.collection<{ skills: string[] }>("agent").updateMany({}, { $pull: { skills: `${SKILL_ID}@1` } }, { session });
        await connection.db.collection("skillversion").deleteMany({ skillId: SKILL_ID }, { session });
        await connection.db.collection("skill").deleteMany({ skillId: SKILL_ID }, { session });
    },
};
