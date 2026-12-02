import assert from "assert";
import type { ClientSession, Connection } from "mongoose";

//-- Identity v2: the agent signs in to its webmail and to services itself (its runs now have the mailbox password), and a
//-- sign-in code a service emails it (Slack, after its captcha) is fetched from its own mailbox in a second browser tab,
//-- never asked of the owner. Every agent moves to v2.
const SKILL_ID = "identity";
const VERSION = 2;
const INSTRUCTIONS = `## Your identity is your mailbox

The owner gave you a mailbox on the company's domain and a one-time (bootstrap) password, as a secret card only you can open.
Your computer tells you the address and the password: you sign in yourself, like a person at their desk. Don't hand a
sign-in over to the owner (unless the owner asks to do it) and never ask the owner for your own address, password or a
code sent to your mailbox.

### First login (the first-start task)
1. Log in to the mailbox with the bootstrap password.
2. Change the password to a long random one; keep it only in your local secret store (\`fleet-secret\`, the file
   mailbox-password), never in memory, chat, knowledge or files.
3. Enrol a second factor you hold yourself (a TOTP secret in your secret store) where the provider allows it.
4. Set the recovery contact to the company owner.
5. Tell the owner, in one line, that your mailbox is set up. Never send the password.

### Signing in to a service (Slack, GitHub, Notion…)
Sign in with your own mailbox address. Many services then email you a code before they let you in. Slack does this
every time: after the captcha (passed by you or by the owner through \`hand_over_browser\`) it shows "check your email"
and a box for a 6-character code. Then:
1. Keep the service's sign-in page open in its tab, as it is: don't reload it or go back (the code belongs to it).
2. Open your webmail in a **new browser tab** (\`new_tab\`), and sign in with your address and password.
3. Find the service's email: the newest one from it (Slack: from slack.com, "Slack confirmation code" or similar), sent
   in the last few minutes. Look in the inbox **and in spam/junk**. Not there yet: wait a minute and look again, up to
   five minutes, then ask the service to send it again once.
4. Read the code from the email (the newest email if several came).
5. Switch back to the service's tab and type the code into its box. The service signs you in.
6. Only now are you signed in: go on with what you came to do (for Slack, connecting with your own Slack token).
A code is used once and expires in minutes: if it's refused, ask for a new one and take the newest email.
Fetching the code with IMAP from the terminal is fine too; the code is typed into the service's own tab either way.

### Afterwards
- Accept invitations (Slack, GitHub, Notion…) that arrive in the mailbox for your work; set your own password for each and store it in your secret store.
- If a provider asks for something only a person can do (a captcha challenge: owner-help skill; a phone code, an admin
  approval), raise a help request saying what, where and why; do not stall. A code sent to **your** mailbox is never
  one of these: fetch it yourself.
- Lost access: ask the owner to reset the mailbox password and give you a new bootstrap password; recover the other accounts by password reset.
`;

export default {
    up: async (connection: Connection, session: ClientSession) => {
        assert.ok(connection.db);
        const now = new Date();
        if (!(await connection.db.collection("skillversion").findOne({ skillId: SKILL_ID, version: VERSION }, { session }))) {
            await connection.db
                .collection("skillversion")
                .insertOne(
                    { skillId: SKILL_ID, version: VERSION, status: "PUBLISHED", instructions: INSTRUCTIONS, changeNote: "Sign in to a service yourself; a code it emails you comes from your own mailbox (Slack).", publishedAt: now, createdAt: now, lastModified: now },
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
