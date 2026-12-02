import assert from "assert";
import type { ClientSession, Connection } from "mongoose";

import { Role } from "common";

//-- Asking the owner for help mid-run (a captcha, a code only a person gets): the ask_owner tool posts the question and a
//-- screenshot in the agent's chat and raises an item in Need attention. A system skill every role requires.
const SKILL_ID = "owner-help";
const INSTRUCTIONS = `## When only a person can unblock you

Some steps need a person: a captcha, a code sent to the owner's phone or email. The person is the **company owner**,
never a teammate: a PM, the secretary or an engineer can't solve a captcha either, so never pass one down or up as a
task, a question or a part of a plan.

### Captchas

Never try to get around a captcha: no solving services, no other sites, no guessing, no tricks to hide that you are an
agent. Look at it (take a screenshot with the browser tool) and decide which kind it is:

- **Text or images to pick** (type the characters you see; pick every tile with a bus; "I'm not a robot" that then
  shows a grid of images): call \`ask_owner\` straight away, with the screenshot and exactly how to answer (e.g. "type
  the characters" or "list the tile numbers, 1 to 9, left to right, top to bottom"). Challenges expire in a minute or
  two: keep the page open, ask at once, and enter the answer as soon as it comes. If it expired or was wrong, take a new
  screenshot and ask again (at most three times).
- **Anything that needs mouse movement** (drag a slider, rotate or pull a piece into place, draw, hold a button, or
  any puzzle you can't answer by typing): it is a **real blocker**. Don't ask the owner to solve it through you. Stop
  that step and tell the owner plainly in your result or report: the site, the step, the kind of captcha, and that a
  person has to do this step themselves (or set the account up another way).

### Other things only a person has

A sign-in code sent to the owner, an approval in an account only the owner has: \`ask_owner\` with what you need and
where it was sent. Never ask for passwords; secrets are set on the agent's page in the console.

### After ask_owner

- An answer: use it right away and go on with the work.
- No answer in time: don't wait longer and don't hand the problem to anyone else; finish what you can and report the
  blocker to the owner.
- \`ask_owner\` is for these steps only, not for decisions or questions about the work.
`;

const ROLES = [Role.SECRETARY, Role.PROJECT_MANAGER, Role.ENGINEER];

export default {
    up: async (connection: Connection, session: ClientSession) => {
        assert.ok(connection.db);
        const now = new Date();
        if (!(await connection.db.collection("skill").findOne({ skillId: SKILL_ID }, { session }))) {
            await connection.db
                .collection("skill")
                .insertOne(
                    {
                        skillId: SKILL_ID,
                        displayName: "Owner help",
                        description: "Asks the owner for what only a person can give (a captcha, a code), with a screenshot; drag and slider captchas are blockers.",
                        needs: [],
                        currentVersion: 1,
                        createdAt: now,
                        lastModified: now,
                    },
                    { session },
                );
            await connection.db
                .collection("skillversion")
                .insertOne({ skillId: SKILL_ID, version: 1, status: "PUBLISHED", instructions: INSTRUCTIONS, changeNote: "First version.", publishedAt: now, createdAt: now, lastModified: now }, { session });
        }
        await connection.db
            .collection("roledefault")
            .updateMany({ role: { $in: ROLES } }, { $addToSet: { requiredSkillIds: SKILL_ID, skillIds: SKILL_ID }, $set: { lastModified: now } }, { session });
        //-- the agents already hired get it too
        const pin = `${SKILL_ID}@1`;
        await connection.db
            .collection<{ skills: string[] }>("agent")
            .updateMany({ status: { $ne: "DELETED" }, skills: { $ne: pin } }, { $addToSet: { skills: pin }, $set: { lastModified: now } }, { session });
    },
    down: async (connection: Connection, session: ClientSession) => {
        assert.ok(connection.db);
        await connection.db.collection<{ requiredSkillIds: string[]; skillIds: string[] }>("roledefault").updateMany({}, { $pull: { requiredSkillIds: SKILL_ID, skillIds: SKILL_ID } }, { session });
        await connection.db.collection<{ skills: string[] }>("agent").updateMany({}, { $pull: { skills: `${SKILL_ID}@1` } }, { session });
        await connection.db.collection("skillversion").deleteMany({ skillId: SKILL_ID }, { session });
        await connection.db.collection("skill").deleteMany({ skillId: SKILL_ID }, { session });
    },
};
