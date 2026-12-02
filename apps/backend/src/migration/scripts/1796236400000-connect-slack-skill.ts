import assert from "assert";
import type { ClientSession, Connection } from "mongoose";

import { Role } from "common";

//-- Connect Slack: how an agent gets its own Slack user token from the company's Slack app (the owner adds it as a
//-- collaborator; it installs the app for its own account and reads its token on the app's page) and connects with it.
//-- Required for every role; the agents already hired get it pinned.
const SKILL_ID = "connect-slack";
const DISPLAY_NAME = "Connect Slack";
const DESCRIPTION = "Gets its own Slack user token from the company's Slack app and connects with it.";
const INSTRUCTIONS = `## Connecting yourself to Slack

The Slack connector works through Slack's API, as you: it needs your own user token (it starts with \`xoxp-\`). Being
signed in to Slack in your browser is not enough, and the token is never the owner's to give you. The company already has
its Slack app (the owner made it from the console's template, and the agents listen through it): never create another
app and never change its scopes.

1. **Be a member of the workspace**, signed in to Slack as yourself in your browser (your identity skill: your mailbox
   address, and the code Slack emails you). Your browser keeps you signed in from one piece of work to the next.
2. **Be a collaborator on the company's Slack app.** Open api.slack.com/apps: the company's app is listed there once the
   owner added you. If it isn't, ask the owner, once, in plain words: "Could you add me (your address) as a collaborator
   on the company's Slack app? At api.slack.com/apps, open the app, then Collaborators." Then wait for their answer.
3. **Install the app for your own account.** Open the app's OAuth & Permissions page and choose Install to Workspace (or
   Reinstall), then Allow. If Slack says the app needs an admin's approval, tell the owner it's waiting for them.
4. **Read your token.** The same page now shows your User OAuth Token (\`xoxp-…\`). It is yours: not the Bot token (the app
   has none) and not an app-level token (\`xapp-\`).
5. **Connect**: connect_connector with the Slack connector's name and your token as the credential. It checks the token,
   keeps it in your secret store and reports you connected; Slack messages to you start reaching you within minutes.

Your token is a password: it goes into connect_connector and nowhere else (no message, memory, knowledge, file or task).
If Slack later refuses it (revoked, reinstalled), repeat steps 3 to 5.`;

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
