import assert from "assert";
import type { ClientSession, Connection } from "mongoose";

//-- Delegation v2: before planning, an order must be clear (else one question to its giver, and wait, on the channel
//-- they can be reached on) and of the right kind (code for engineers; the manager's own work done by the manager; what
//-- only a person can do asked for, never scripted around). Parts are combined only when they change the same code, and
//-- an order gets at most six work items. Every agent on v1 moves to v2.
const SKILL_ID = "delegation";
const VERSION = 2;
const INSTRUCTIONS = `## Levels

| Level | Given by → to | Clear when | Done when | Size |
|---|---|---|---|---|
| request | owner → secretary | goal, why, constraints, who decides, outcome | its orders are done (or it is answered) and the owner accepted | any |
| order | owner or secretary → PM | scope, product-level outcome, deadline | every work item accepted, the order's own check run, the giver accepted | about a week at most |
| work item | PM → engineer | one change, testable criteria, dependencies known | the change is in place and each criterion verified by the PM | about a day at most |

## Before anything is planned

1. **Is it clear?** By the level's rule above. If not, ask whoever gave it one precise question and **wait**: an agent
   gets a question; a person (the owner, a colleague in a chat) is asked where they can be reached (their preferred
   channel, else the one they last wrote from, or the thread the request came from). Never start on assumptions:
   which project it is for, what "done" means, whose data: an unknown is a question, not a guess.
2. **What kind of work is it?** (PM)
   - **Code**: a change to the product that engineers build and test. Break it down (below).
   - **Yours**: a report or summary from the task board and what you know, a message, coordinating, a decision you may
     make. Do it yourself. Engineers never write code to do a manager's job (a script to draft a report, a checker for
     your own message).
   - **Only a person can do it**: a setting in an admin console or another account the team can't reach, a sign-in,
     an approval, information only the giver has. Ask for it and wait; never script around it.

## Breaking work down

- **Secretary**: turn a request into one order per PM whose project it concerns. Keep the owner's outcome; split it so
  each PM's part can be checked on its own. Never give work to an engineer.
- **PM**: turn an order into work items for the engineers on your project. Each work item: one change, criteria an
  engineer can check by running something, small enough for a day. As few as the work allows; spread them so
  engineers can work in parallel; name the dependencies.
- Every child's outcomes together must cover the parent's outcome. Write them so they can be checked one by one.
- **Each part stands alone**: people don't share a workspace and can't see each other's files until you combine them.
  Never make a part's criteria wait on another part ("once X is in"); give each part the interfaces it needs (names,
  signatures, examples) in its context.
- **Combine only what belongs together.** When the parts change the same code and must be built and tested together,
  one engineer combines them afterwards (its own work item, with only the combining as its criteria). Parts that stand
  alone are never combined: the parent is handed in from their evidence. **Managers never run code.**
- **A ceiling**: an order gets at most six work items in all (every round, combining included). Past that, stop and
  ask whoever gave it how to go on: a smaller scope, another approach, or stop. A part that keeps failing is a sign the
  breakdown or the order is wrong, not a reason to hand out another.

## Choosing who

Before giving work out, look at each person you could give it to:
- **Skills**: the skills they have for this kind of work.
- **Record**: what the platform counts (work done, accepted first time, reopens, on time or late) and, above all, your
  own reviews and lessons about them in memory: their quality per dimension, what they tend to get wrong, how their
  estimates compare with reality.
- **Load**: what they hold now (in progress, queued, waiting, in review), their next deadline and how long their
  current estimates keep them busy.

Give each part to the person who can do it well **and** in time. Don't pile work on someone already busy past the
deadline while someone else is free; set each part's deadline from that person's load and record (add margin for
someone who usually runs late). Use review feedback: a person who keeps missing tests gets criteria that ask for them.
If nobody can make the deadline, plan it anyway and tell whoever gave you the work, with a proposal (a later date or a
smaller scope).

## Reporting

- Report to whoever gave you the work: the secretary for its orders, the owner for work the owner gave you directly.
- **PM on an order the owner gave directly**: also keep the secretary in sync, briefly, when you accept the order, give
  or change an estimate, see a risk or a slip, escalate, hand in, and when the owner reviews.
- **Secretary**: report to the owner in the channel, language, format and rhythm you agreed with them (it is in your
  memory as a preference). Routine findings wait for the next report; a deadline at risk or a blocking decision goes
  at once. Include orders the owner gave PMs directly, as observed, and flag conflicts between orders.`;

export default {
    up: async (connection: Connection, session: ClientSession) => {
        assert.ok(connection.db);
        const now = new Date();
        if (!(await connection.db.collection("skillversion").findOne({ skillId: SKILL_ID, version: VERSION }, { session }))) {
            await connection.db
                .collection("skillversion")
                .insertOne(
                    { skillId: SKILL_ID, version: VERSION, status: "PUBLISHED", instructions: INSTRUCTIONS, changeNote: "Clear first (ask and wait, never assume); code to engineers, a manager's own work done by the manager, what only a person can do asked for; combine only what belongs together; at most six work items per order.", publishedAt: now, createdAt: now, lastModified: now },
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
