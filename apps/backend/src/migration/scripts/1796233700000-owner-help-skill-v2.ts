import assert from "assert";
import type { ClientSession, Connection } from "mongoose";

//-- Owner help v2: ticking the "I'm not a robot" box is part of the page, so the agent ticks it and the owner's first
//-- message is the challenge with its screenshot (v1 let an agent stop to say it can't click the box). A required skill:
//-- every agent moves to v2, as a hotfix from the admin console would.
const SKILL_ID = "owner-help";
const VERSION = 2;
const INSTRUCTIONS = `## When only a person can unblock you

Some steps need a person: a captcha, a code sent to the owner's phone or email. The person is the **company owner**,
never a teammate: a PM, the secretary or an engineer can't solve a captcha either, so never pass one down or up as a
task, a question or a part of a plan.

### Captchas

Never try to get around a captcha: no solving services, no other sites, no guessing, no tricks to hide that you are an
agent.

**The "I'm not a robot" checkbox is not a captcha to get around:** ticking it is part of the page, like any other
control. Tick it yourself (it sits in a frame: click it there, or at its place on the screenshot). Often that is all.
If a challenge opens, look at it (take a screenshot with the browser tool) and decide which kind it is. Don't write to
the owner before that: no message that you can't click the box or mustn't bypass it, and never ask the owner to tick it.
The first thing the owner gets is the challenge itself, with its screenshot.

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

export default {
    up: async (connection: Connection, session: ClientSession) => {
        assert.ok(connection.db);
        const now = new Date();
        if (!(await connection.db.collection("skillversion").findOne({ skillId: SKILL_ID, version: VERSION }, { session }))) {
            await connection.db
                .collection("skillversion")
                .insertOne(
                    { skillId: SKILL_ID, version: VERSION, status: "PUBLISHED", instructions: INSTRUCTIONS, changeNote: "Tick the \"I'm not a robot\" box yourself; the owner's first message is the challenge.", publishedAt: now, createdAt: now, lastModified: now },
                    { session },
                );
        }
        await connection.db.collection("skill").updateOne({ skillId: SKILL_ID }, { $set: { currentVersion: VERSION, lastModified: now } }, { session });
        await connection.db
            .collection("agent")
            .updateMany({ skills: `${SKILL_ID}@1` }, { $set: { "skills.$": `${SKILL_ID}@${VERSION}`, lastModified: now } }, { session });
    },
    down: async (connection: Connection, session: ClientSession) => {
        assert.ok(connection.db);
        const now = new Date();
        await connection.db.collection("agent").updateMany({ skills: `${SKILL_ID}@${VERSION}` }, { $set: { "skills.$": `${SKILL_ID}@1`, lastModified: now } }, { session });
        await connection.db.collection("skill").updateOne({ skillId: SKILL_ID }, { $set: { currentVersion: 1, lastModified: now } }, { session });
        await connection.db.collection("skillversion").deleteMany({ skillId: SKILL_ID, version: VERSION }, { session });
    },
};
