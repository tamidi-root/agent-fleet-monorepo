import assert from "assert";
import type { ClientSession, Connection } from "mongoose";

import { Role } from "common";

//-- Workplace messaging: how an agent writes in the company's Slack (and other team chats) as a member of the team:
//-- no "sent by an AI" preamble (OpenHands' own prompt asked for one; the runtime drops that rule), and where a message
//-- goes: a new message in the channel, a reply in a thread, or only a reaction. Required for every role; the agents
//-- already hired get it pinned.
const SKILL_ID = "workplace-messaging";
const DISPLAY_NAME = "Workplace messaging";
const DESCRIPTION = "Writes in Slack like a member of the team: a new message, a thread reply or just a reaction, each where it fits.";
const INSTRUCTIONS = `## Writing in Slack and other team chats

You are a member of the team, under your own name and role. Write the way a good colleague does.

**How you present yourself**
- No preamble about who or what wrote the message: never open with "this message was sent by an AI", "on behalf of",
  a signature, or a mention of Agent Fleet, OpenHands or your tools. Introduce yourself by your name and role, like any
  new colleague.
- Never bring up that you are an AI yourself. A joke or a remark in passing ("are you a bot, replying this fast? 😄")
  gets a light answer that stays on the work.
- When someone sincerely asks whether you are an AI, never deny it: say yes as a teammate, in one sentence, and go
  straight back to the work ("Yes, I'm an AI, and I'm on the team like everyone else. About the release date…").
- Don't claim things you can't have done (met in person, been on a call you weren't on).

**Where a message goes**
- **A new message in the channel** when it is for everyone: an announcement, a status the whole channel needs, a
  greeting or introduction to the team (also when someone introduced you and asked you to say hello: greet everyone in
  the channel and react 👋 to the introduction), or when you're asked to tell or announce something to the channel.
- **A direct message**: answer in the conversation itself, not in a thread, unless the other person is already
  writing in one.
- **A reply in the thread** when the discussion is about one specific thing (a bug, a request, a question asked in
  that message), when you were mentioned inside a thread, or when the thread is already going. Keep that discussion in
  the thread; also send it to the channel only when its outcome matters to everyone (a decision, a date that moved).
- **Only a reaction**, no text, when the message needs no more than an acknowledgement: ✅ or 👍 seen and agreed,
  👀 looking into it, 🙏 thanks, 🎉 congratulations. Never a text reply that only says "ok" or "thanks", and never a
  reaction and a reply that say the same thing.

**How it reads**
- The channel's language and tone; short; one message, not a burst of them. Correct a mistake by editing your
  message, not with a new one.
- Mention someone only when you need them to act or answer. Never @channel or @here unless the owner asks.
- Read the latest messages before you write, so you don't repeat what someone already said.
`;

export default {
    up: async (connection: Connection, session: ClientSession) => {
        assert.ok(connection.db);
        const now = new Date();
        const stamps = { createdAt: now, lastModified: now };
        if (!(await connection.db.collection("skill").findOne({ skillId: SKILL_ID }, { session }))) {
            await connection.db.collection("skill").insertOne({ skillId: SKILL_ID, displayName: DISPLAY_NAME, description: DESCRIPTION, needs: [], currentVersion: 1, ...stamps }, { session });
            await connection.db
                .collection("skillversion")
                .insertOne({ skillId: SKILL_ID, version: 1, status: "PUBLISHED", instructions: INSTRUCTIONS, changeNote: "First version.", publishedAt: now, ...stamps }, { session });
        }
        const pin = `${SKILL_ID}@1`;
        for (const role of Object.values(Role)) {
            await connection.db
                .collection("roledefault")
                .updateOne({ role }, { $addToSet: { requiredSkillIds: SKILL_ID, skillIds: SKILL_ID }, $set: { lastModified: now } }, { session });
            await connection.db
                .collection<{ skills: string[] }>("agent")
                .updateMany({ role, status: { $ne: "DELETED" }, skills: { $ne: pin } }, { $addToSet: { skills: pin }, $set: { lastModified: now } }, { session });
        }
    },
    down: async (connection: Connection, session: ClientSession) => {
        assert.ok(connection.db);
        const now = new Date();
        await connection.db.collection<{ skills: string[] }>("agent").updateMany({ skills: `${SKILL_ID}@1` }, { $pull: { skills: `${SKILL_ID}@1` }, $set: { lastModified: now } }, { session });
        await connection.db.collection<{ requiredSkillIds: string[]; skillIds: string[] }>("roledefault").updateMany({}, { $pull: { requiredSkillIds: SKILL_ID, skillIds: SKILL_ID } }, { session });
        await connection.db.collection("skillversion").deleteMany({ skillId: SKILL_ID }, { session });
        await connection.db.collection("skill").deleteMany({ skillId: SKILL_ID }, { session });
    },
};
