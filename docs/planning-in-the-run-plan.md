# Planning inside the run: think, ask, resume

Status: agreed design (2026-12-11), not built. Follows the failed order of 2026-12-11 (Nathan, "Mở lại chức năng sản
xuất … đưa lên staging"). Errors fed back and failures that say why are PR #102; this replaces the blind plan itself.

## 1. The problem

A task starts with one blind call, `TaskLoop.plan()`: one model request, no tools, that must answer one JSON object
with everything decided before anything was read (clear or not, hours, deadline, browser, connectors, and how: `do`,
`person`, or `parts` with every part written out). Then `settle()`, then `do()` or `delegate()`.

- **Blind.** A PM splits work without having opened the repo, the board or the knowledge.
- **All or nothing.** One reply carries the whole plan (up to 8,000 tokens of JSON); malformed after one retry, the
  whole try fails.
- **A question ends the work.** `ask_giver` ends the run; the answer starts a new try that plans again from scratch,
  with an "answers" list rebuilt every time. What the agent read and thought is lost.

The aim is what a coding agent (Claude Code) does with its user: read first, think, ask what matters (several
questions at once, with options), wait, and go on **in the same session**; show a plan for bigger work and start
when it is approved.

## 2. One session per task, paused and resumed

- A task's run is one conversation, saved with the task's workspace on the agent's computer. The OpenHands SDK
  does this already: `Conversation(persistence_dir=…, conversation_id=…)` writes every event to disk and restores
  the session by id. `inner.py` creates every run (task runs and chat turns) without either, in memory and with
  `delete_on_close=True`, hence "No persistence_dir provided" in the logs. Task runs get a persistence directory in
  the task's workspace and the task's id as the conversation id, kept until the task closes; chat turns stay as
  they are.
- Asking pauses the run: the session is saved, the task goes WAITING, the lease is given back.
- The answer resumes **the same session**, as the next message to it. Nothing is planned again; nothing read is read
  again. A reopen after review resumes it too, with the review as the message.
- A session that can't be restored (another computer, a lost volume) starts fresh with a summary: the task, the
  questions and answers so far, the plan if one was approved.

## 3. Explore, then decide with tools

The run starts at once, lean (no connectors, no browser), and reads what it needs: the repo (for a PM, read only),
the board, recalled knowledge. Decisions are tools, each checked as it is called; a mistake comes back as a tool
error the run fixes on the spot, never a crash:

| Decision | Tool |
| --- | --- |
| Questions | `ask(to, questions[])`: §4 |
| Estimate, deadline | `estimate(hours, deadline_ok, note)`, in the agents' own working time (not a person's): required before any part is given or any work tool used; a tight deadline is told to the giver at once |
| The plan, for bigger work | `propose_plan(text, parts?)`: §5 |
| Needs the tenant owner | `ask_owner(request)` (exists) |
| Split | `give_part(to, summary, outcome, context, days, tags)`: one call per part, checked against ROLE_CAN, the project and the outcome; then `wait_for_parts()` pauses the run until they are in |
| Do it | the work, then `hand_in` (exists) |
| Connectors, browser | `load_tools(connectors…, browser)` when it finds it needs them |

`plan()`, `settle()`, `should_delegate()` and the per-try "answers" list are removed (green field, no compatibility
path).

## 4. Asking like a colleague

- **One message, up to 4 questions**, each with 2–4 options and the one the agent recommends first; the answer may
  be a pick or free text. It goes where the asked person is: the giver's thread (Telegram, console chat, Slack…), or
  the platform channel for an agent.
- **When to ask:** only when the answer changes what gets built. Otherwise the agent picks the sensible default and
  states it (in the plan, or in the hand-in).
- **Who may be asked:** anyone on the team who can answer, the same way (pause, resume): a PM asks an engineer about
  the code, an engineer its PM about scope, anyone the secretary about company facts. What only the tenant owner can
  decide or do goes to the tenant owner, never to an agent.
- **Guards, in code, not in the prompt:**
  - the same question to the same person twice on one task is refused (the tool says it was asked, with the answer);
  - at most 5 asks per task; after that the run goes on with what it has and says what is missing in the hand-in;
  - a request that is the tenant owner's (OWNER_ONLY) is refused when addressed to an agent: the tool points to
    `ask_owner`.

## 5. Plan approval

- **Asked for** when the giver is the tenant owner or the secretary, and the work is above a size: more than about
  an hour of agent work, more than one engineer, or it touches production. The run sends the plan (what changes, who does which
  part, the estimate, the defaults it chose) and pauses; "go" resumes it, a change resumes it with the change.
- **Below that size**, the plan is one line to the giver and the work starts.
- **Between agents** (a PM giving a part to an engineer) there is no approval: the giver planned it.

## 6. Silence

- A question or plan to the tenant owner unanswered for **4 working hours** gets **one reminder**; then the task
  waits, shown as waiting for them on the board and in Need attention. It never times out into a guess.
- A question to an agent unanswered for **1 hour** goes to that agent's PM, or to the tenant owner for a PM or the
  secretary.

## 7. Costs and limits

- A run's standing prompt is large (~80k input tokens, mostly cached: Nathan's turn cost $0.13); planning becomes a
  few steps instead of one call: about $0.10–0.30 more per task, against fewer reopened or wrong parts.
- The run's step and budget caps apply from its first step (today planning sits outside the run's cap).
- A paused session costs nothing while it waits; resuming re-reads its cached prefix.

## 8. Order of work

1. Session persistence and resume (`do()` paused on `ask_giver` resumes on the answer), with tests that pause and
   resume a real `TaskLoop` against a scripted model.
2. The `ask` tool (multi-question, options, any teammate), its guards, the answer routed to the paused task, the
   reminder and escalation of §6.
3. `estimate`, `give_part`, `wait_for_parts`, `load_tools`, `propose_plan` and approval; `handle_task` starts the run
   directly for every role.
4. Remove `plan()`, `settle()`, `should_delegate()`; rewrite the `delegation` / `planning` skills for the tools
   (published through the admin API, not a migration).
5. An end-to-end test (order → explore → ask → resume → parts → hand-in → review) in CI, and a smoke order on staging
   (Nam) before the production release.
