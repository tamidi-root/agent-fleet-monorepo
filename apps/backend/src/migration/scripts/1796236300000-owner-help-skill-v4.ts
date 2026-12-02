import assert from "assert";
import type { ClientSession, Connection } from "mongoose";

//-- Owner help v4: the browser is also handed over whenever the owner asks for it (to see or use the agent's browser), and
//-- only ever to the owner; signing in and emailed codes stay the agent's own job (identity skill). Every agent moves to v4.
const SKILL_ID = "owner-help";
const VERSION = 4;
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
The first thing the owner gets is the hand-over of the challenge itself.

- **Any challenge** (images to pick, text to type, a slider to drag, a puzzle): go to it, leave the page as it is, and
  call \`hand_over_browser\` with one or two sentences on what to do. The owner sees your page live and does the
  challenge in it with their own mouse and keyboard; you wait. When it returns, look at the page again with the browser
  and go on. Don't touch the page while it is handed over, and don't describe the challenge in a separate message.
- Never ask the owner to answer a challenge through you (\`ask_owner\` with a screenshot, the characters to type, the
  tiles to pick): it doesn't work. If the hand-over didn't work (the tool says so), it is a **real blocker**: stop that
  step and report the site, the step and the kind of captcha to the owner.
- If the owner didn't finish in time, don't hand it over again in this run: report the blocker to the owner.

### Other things only a person has

A sign-in code sent to the owner, an approval in an account only the owner has: \`ask_owner\` with what you need and
where it was sent. Never ask for passwords; secrets are set on the agent's page in the console.

### Handing your browser over

\`hand_over_browser\` gives the **owner** your browser, live: for a captcha challenge (above), and whenever the owner
asks to see or use your browser (go to the page they mean first, then hand it over). Only ever to the owner: never to a
teammate, and never ask a teammate to look at or use your browser. Signing in with your own address and password, and
codes sent to your own mailbox, are yours to do (identity skill), unless the owner asks to do it themselves.

### After ask_owner or hand_over_browser

- An answer: use it right away and go on with the work.
- No answer or no hand-over in time: don't wait longer and don't hand the problem to anyone else; finish what you can and report the
  blocker to the owner.
- Neither is for decisions or questions about the work.
`;

export default {
    up: async (connection: Connection, session: ClientSession) => {
        assert.ok(connection.db);
        const now = new Date();
        if (!(await connection.db.collection("skillversion").findOne({ skillId: SKILL_ID, version: VERSION }, { session }))) {
            await connection.db
                .collection("skillversion")
                .insertOne(
                    { skillId: SKILL_ID, version: VERSION, status: "PUBLISHED", instructions: INSTRUCTIONS, changeNote: "Hand the browser over whenever the owner asks; only ever to the owner; sign-ins and emailed codes stay yours.", publishedAt: now, createdAt: now, lastModified: now },
                    { session },
                );
        }
        await connection.db.collection("skill").updateOne({ skillId: SKILL_ID }, { $set: { currentVersion: VERSION, lastModified: now } }, { session });
        await connection.db
            .collection("agent")
            .updateMany({ skills: `${SKILL_ID}@3` }, { $set: { "skills.$": `${SKILL_ID}@${VERSION}`, lastModified: now } }, { session });
    },
    down: async (connection: Connection, session: ClientSession) => {
        assert.ok(connection.db);
        const now = new Date();
        await connection.db.collection("agent").updateMany({ skills: `${SKILL_ID}@${VERSION}` }, { $set: { "skills.$": `${SKILL_ID}@3`, lastModified: now } }, { session });
        await connection.db.collection("skill").updateOne({ skillId: SKILL_ID }, { $set: { currentVersion: 3, lastModified: now } }, { session });
        await connection.db.collection("skillversion").deleteMany({ skillId: SKILL_ID, version: VERSION }, { session });
    },
};
