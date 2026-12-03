import assert from "assert";
import type { ClientSession, Connection } from "mongoose";

//-- Owner help v5: the agent no longer ticks "I'm not a robot" itself: it hands the browser over with the box unticked, and
//-- the owner ticks it and does any challenge. A challenge expires about two minutes after it opens, and the hand-over
//-- takes longer than that to reach the owner. Every agent moves to v5.
const SKILL_ID = "owner-help";
const VERSION = 5;
const INSTRUCTIONS = `## When only a person can unblock you

Some steps need a person: a captcha, a code sent to the owner's phone or email. The person is the **company owner**,
never a teammate: a PM, the secretary or an engineer can't solve a captcha either, so never pass one down or up as a
task, a question or a part of a plan.

### Captchas

Never try to get around a captcha: no solving services, no other sites, no guessing, no tricks to hide that you are an
agent.

**Don't tick the "I'm not a robot" checkbox yourself.** The challenge it opens expires about two minutes later, and a
hand-over takes longer than that to reach the owner: a challenge you open is often dead by the time they see it. So:

- **A checkbox captcha** ("I'm not a robot", reCAPTCHA, hCaptcha, Turnstile): fill in the page up to it (the address,
  the form), leave the box unticked, and call \`hand_over_browser\` right away: "Please tick 'I'm not a robot' and do
  the challenge if one opens, then press Done." The owner ticks it and does any challenge in your page, live.
- **A challenge already open** (images to pick, text to type, a slider to drag, a puzzle, without a box to tick): leave
  the page as it is and call \`hand_over_browser\` at once with one or two sentences on what to do.
- Don't write to the owner before the hand-over (no message that there is a captcha or that you mustn't bypass it): the
  first thing they get is the hand-over itself. You wait while they work; don't touch the page. When it returns, look
  at the page again with the browser and go on (press the page's own button, e.g. "Continue", if it is still there).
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
                    { skillId: SKILL_ID, version: VERSION, status: "PUBLISHED", instructions: INSTRUCTIONS, changeNote: "Don't tick 'I'm not a robot' yourself: hand the browser over with it unticked, so the challenge opens while the owner is there.", publishedAt: now, createdAt: now, lastModified: now },
                    { session },
                );
        }
        await connection.db.collection("skill").updateOne({ skillId: SKILL_ID }, { $set: { currentVersion: VERSION, lastModified: now } }, { session });
        await connection.db
            .collection("agent")
            .updateMany({ skills: `${SKILL_ID}@4` }, { $set: { "skills.$": `${SKILL_ID}@${VERSION}`, lastModified: now } }, { session });
    },
    down: async (connection: Connection, session: ClientSession) => {
        assert.ok(connection.db);
        const now = new Date();
        await connection.db.collection("agent").updateMany({ skills: `${SKILL_ID}@${VERSION}` }, { $set: { "skills.$": `${SKILL_ID}@4`, lastModified: now } }, { session });
        await connection.db.collection("skill").updateOne({ skillId: SKILL_ID }, { $set: { currentVersion: 4, lastModified: now } }, { session });
        await connection.db.collection("skillversion").deleteMany({ skillId: SKILL_ID, version: VERSION }, { session });
    },
};
