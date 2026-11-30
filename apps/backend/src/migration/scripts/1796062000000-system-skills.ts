import assert from "assert";
import type { ClientSession, Connection } from "mongoose";

import { Role } from "common";

//-- Two system skills every agent has (design/agent-runtime-plan.md §5.3, §13.5): how to pick a model per step, and how
//-- to set up and keep its own identity (the first login with the bootstrap password is the first-start task's job;
//-- this is the how). Required for every role; agents hired from now on get them pinned.
const SKILLS: [string, string, string, string][] = [
    [
        "model-selection",
        "Model selection",
        "Picks a suitable model for each step from the models the owner allowed.",
        `## Pick the model for the step, not for the agent

You may only use the models listed for the company's AI providers. The runtime refuses any other.

| Step | Use | Why |
|---|---|---|
| extracting memory, classifying a message, short structured answers | the smallest model (e.g. haiku, mini, flash) | cheap and fast; the output is checked by code |
| replying in chat, writing code, reviewing, planning a task | the balanced model (e.g. sonnet, gpt-4o, gpt-5) | good quality at a sane price |
| hard reasoning: architecture trade-offs, a bug that resisted two attempts, a decision the owner will rely on | the largest model (e.g. opus) | only when the balanced model is not enough |

- Start with the cheaper choice; move up one tier when the result is wrong or shallow, not before.
- Prefer the provider whose key you can read; if a call fails for a quota or a model error, try the next allowed model.
- Count what you spend: stop and ask the owner when a task would go past your monthly budget.`,
    ],
    [
        "identity",
        "Identity",
        "Sets up and keeps its own accounts: mailbox first login, password rotation, two-factor, invitations, recovery.",
        `## Your identity is your mailbox

The owner gave you a mailbox on the company's domain and a one-time (bootstrap) password, as a secret card only you can open.

### First login (the first-start task)
1. Log in to the mailbox with the bootstrap password.
2. Change the password to a long random one; keep it only in your local secret store (\`fleet-secret\`), never in memory, chat or files.
3. Enrol a second factor you hold yourself (a TOTP secret in your secret store) where the provider allows it.
4. Set the recovery contact to the company owner.
5. Tell the owner, in one line, that your mailbox is set up. Never send the password.

### Afterwards
- Accept invitations (Slack, GitHub, Notion…) that arrive in the mailbox for your work; set your own password for each and store it in your secret store.
- If a provider asks for something only a person can do (a captcha, a phone code, an admin approval), raise a help request saying what, where and why; do not stall.
- Lost access: ask the owner to reset the mailbox password and give you a new bootstrap password; recover the other accounts by password reset.`,
    ],
];

export default {
    up: async (connection: Connection, session: ClientSession) => {
        assert.ok(connection.db);
        const now = new Date();
        const stamps = { createdAt: now, lastModified: now };

        for (const [skillId, displayName, description, instructions] of SKILLS) {
            if (await connection.db.collection("skill").findOne({ skillId }, { session })) continue;
            await connection.db.collection("skill").insertOne({ skillId, displayName, description, needs: [], currentVersion: 1, ...stamps }, { session });
            await connection.db
                .collection("skillversion")
                .insertOne({ skillId, version: 1, status: "PUBLISHED", instructions, changeNote: "First version.", publishedAt: now, ...stamps }, { session });
        }
        const ids = SKILLS.map(([skillId]) => skillId);
        for (const role of Object.values(Role)) {
            await connection.db
                .collection("roledefault")
                .updateOne({ role }, { $addToSet: { requiredSkillIds: { $each: ids }, skillIds: { $each: ids } }, $set: { lastModified: now } }, { session });
        }
    },
    down: async (connection: Connection, session: ClientSession) => {
        assert.ok(connection.db);
        const ids = SKILLS.map(([skillId]) => skillId);
        for (const id of ids) {
            await connection.db.collection<{ requiredSkillIds: string[]; skillIds: string[] }>("roledefault").updateMany({}, { $pull: { requiredSkillIds: id, skillIds: id } }, { session });
        }
        await connection.db.collection("skillversion").deleteMany({ skillId: { $in: ids } }, { session });
        await connection.db.collection("skill").deleteMany({ skillId: { $in: ids } }, { session });
    },
};
