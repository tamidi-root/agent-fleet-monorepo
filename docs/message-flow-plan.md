# Message flow: implementation plan

Implements the board https://claude.ai/artifact/BqYMnpw4ApdELM14C3YDrs, described in `ai-agent-fleet-design.md` §10 "Inbound flow (any source)".

Every box and arrow on the board is listed below with:
- what the code does today,
- what changes,
- the test that proves it.

Status:
- **built**: works today and keeps working through the refactor; its existing tests must stay green.
- **partial**: works for some sources only.
- **new**: not built.

## Where the code is today

| Path | Today |
|---|---|
| Console chat | `main.py` `chat()`, called from `step()` for `MESSAGE` items on `console:<agentId>`. |
| Slack | `main.py` `slack_chat()`. |
| Lark | `main.py` `lark_chat()`. |
| Internal messages | `tasks.py` `handle_message()`. It handles `trust_check`, `trust_answer` and `feedback`; anything else is only digested, with no triage and no reply. |
| Proof of sender, identity | `identity.resolve`; `slack.user_email` / Lark profile email; `mail.verify_email` (DKIM, tool use only). |
| Rules | `left_by_agent` (Slack and Lark only), `gather` (console only), `reached` (trusted senders), the skips in fleet-host's `slack.ts` / `lark.ts`. |
| fleet-host | `chat/watch.ts` holds Slack and Lark as two hard-wired maps; `ChatProvider = "slack" \| "lark"`. |
| Chat tasks | `recordOwnerTask` / `recordChatTask` set `createdByUserId: tenant.ownerId` and no `createdByAgentId`, so the tenant owner reviews them. |

`chat()`, `slack_chat()` and `lark_chat()` each repeat the same steps: who is it, triage, act, reply, remember. That repetition is why the board's shared steps drift apart between sources.

One message can go through up to six separate model calls today, each with its own prompt, glued together by English "notes":
- `triage` (reply / check / task / none),
- `still_open` (is a late message still open?),
- `owners_word` (did the tenant owner just say who someone is?),
- the task draft,
- the reply (`complete()`, no tools),
- `extract` (which also infers the tenant owner's rules and knowledge documents).

The steps can disagree because none of them sees the whole picture: triage said "check" while the reply believed it had no tools, a status question became a task, and the look leaked private memory. The target design replaces them with one agent turn with tools (Phase 7) and remembers in batches (Phase 8).

## Phase 0: land what's pending

- Commit the `take_on_checked` re-triage. It's in `tasks.py` and `test_trust_chain.py`; 311 tests pass. This is the board's "held → handled again once confirmed".

## Phase 1 (runtime): one pipeline, one adapter per source

New module `agent_runtime/sources.py`.

**`Incoming`** is one message from any source. Everything after the source reads only its generic fields:
- `sender`: the proven account (filled by `prove`)
- `place`: an opaque id of where it was said (a DM, a channel, a mailbox conversation, the console chat, an agent pair)
- `reply_to`: an opaque id of the earlier message it replies to, or none
- `group`: whether many people talk in that place
- `mentions_me`
- `text`, `files`, `sent_at`

Only the `Source` reads the rest: `provider` and `raw` (the source's own item: Slack `ts`, email `Message-ID`, …). Turning a thread, a quoted message or an `In-Reply-To` into `reply_to` is the source's job.

**`Source`** is the runtime half of an adapter. It has one subclass per provider: `ConsoleSource`, `AgentSource`, `SlackSource`, `LarkSource`, and `EmailSource` (Phase 4). Each implements:
- `poll() -> list[Incoming]`: every new message, follow-ups included. How it gets them is its own business: fleet-host's `chat/messages`, the console's `chat/replies`, the internal `relay/since` (Phase 2). The runtime merges all sources into one incoming stream.
- `done(incoming)` / `failed(incoming)`: acks it the source's way (fleet-host `done`, the SQS pointer's `ack` when it arrives).
- `incoming(item) -> Incoming`
- `prove(incoming) -> Proof`: account id plus the proven email or agent id, per provider:
  - console: the signed-in user (`fromUserId`);
  - agent: `fromAgentId`, which the platform authenticated;
  - Slack and Lark: the profile email;
  - email: DKIM.
- `say(incoming, text)`: the reply, the way it came:
  - console: seal, then `relay/send` with `toOwner`;
  - agent: seal, then `relay/send` to `fromAgentId` in the same `threadKey`;
  - Slack: `slack.post` in the thread;
  - Lark: `lark_reply`;
  - email: SMTP reply.
- `tone`: how to write for it (Slack mrkdwn, plain text, …).

**`Agent.receive(incoming, source)`** is the only handler. It runs the board's steps in order:
1. proof,
2. who is it,
3. shared rules (unverified → held),
4. triage: for me? (group channels only) and which session (every source),
5. the agent turn,
6. send,
7. remember.

Phase 1 moves today's steps behind `handle` unchanged (triage, act, reply). Phase 7 then replaces steps 4–5 in this one place.

`chat()`, `slack_chat()`, `lark_chat()` and the catch-all branch of `handle_message()` shrink to building an `Incoming` and calling `handle`.

Rules:
- No provider-specific branch below `receive`. Provider names may appear only in the `Source` subclasses.
- `extract` (Remember) runs after the source is acked or done. Today's order is kept: a memory failure never repeats a reply.

**Tests:**
- Every existing test in `test_chat_handling.py`, `test_slack*.py`, `test_lark_sign_in.py`, `test_trust_chain.py`, `test_quick_look.py`, `test_late_messages.py` and `test_main.py` passes unchanged. That shows the refactor changes no behaviour.
- New `test_sources.py`: for each source, `incoming`, `prove` and `say` against fakes.
- New `test_pipeline.py`: one table-driven test runs each source through the same scenarios. Each row checks the reply target, the memory digest and the platform calls made:

| Scenario | Expected result |
|---|---|
| tenant owner asks a quick question | reply |
| tenant owner asks for a status | answered after looking it up (today through a look; Phase 7: tools in the turn) |
| tenant owner asks for work | task recorded |
| unverified sender asks for work | held, trust check sent |
| quiet channel, nothing to answer | none |
| an answer to waiting work | passed to that work, no new task |

## Phase 2 (runtime): agents are answered

An internal message that isn't a control message (`trust_check`, `trust_answer`, `feedback`) goes through `handle` with `AgentSource`. Control messages stay first and unchanged.

- **Proof (agent):** `fromAgentId` maps to `Sender(trust="trusted", how="platform")`. There's no lookup in memory beyond the agent's name and role from `lookup/members`.
- **No reply storm:** the turn may call `no_reply` on any source (Phase 7). The prompt says that a message from an agent that asks nothing (thanks, OK, done, a plain report) needs no reply. That is what ends agent conversations. The burst backstop (Phase 3) covers `conversation = internal:<threadKey>`. If Phase 2 lands before Phase 7, triage's `none` does this job until then.
- **Reading follow-ups (backend, used only inside `AgentSource.poll`):** new `POST /agent-runtime/relay/since {threadKey, after}` returns the stored sealed rows of an internal thread after a time, like `chat/replies` does for the console. It's needed because the SQS FIFO queue keeps one item in flight per thread: a follow-up's pointer isn't delivered until the first message is acked, and acking early would lose it if the turn crashes. A row read this way is marked answered; its pointer is only acked when it arrives.
- **Task:** an agent's request for work (`take_on_task`) is a task given by that agent, so it is reviewed by that agent. This uses the normal `POST tasks` path with `ownerAgentId` set to this agent, which is already allowed by `requireChain` / `requireTaskReach` for the chain. Outside the chain, the existing errors become the reply ("ask my PM").

**Tests** (`test_pipeline.py` rows plus `test_pipeline.py`):
- A PM asks an engineer "Did the deploy finish?": the answer looks it up with read-only tools and is sent sealed on the same thread.
- Two agents ping-pong: the acknowledgement that closes the exchange gets `no_reply`, so the exchange ends.
- Two agents exchange real questions all day at a normal pace: every one is answered, with no hourly cap.
- A runaway exchange (21 replies in 10 minutes) pauses until a person writes or the conversation is quiet for 10 minutes.
- `trust_check` and `trust_answer` still bypass the turn (existing tests).
- `feedback` is still kept as a lesson, and is now also answered.

## Phase 3: the shared rules, for every source

| Rule | Today | Change | Test |
|---|---|---|---|
| Skip own, automated and bulk | fleet-host: Slack skips non-message subtypes and its own account; Lark skips its own. | One runtime guard as well (the sender is this agent, or the source marks it automated). Adapters keep their early skip. | One row per source in `test_pipeline.py`; fleet-host `chat.test.ts` for a bot message and an own message. |
| No reply storm | Slack and Lark: a cap of 6 agent replies an hour per conversation (`left_by_agent`, `AGENT_REPLIES`). Too low for agents that work together. | Remove the hourly cap. (1) The turn may call `no_reply` to an agent's message that asks nothing, on every source. (2) Burst backstop in `handle`, keyed by `incoming.conversation`: more than 20 replies to agents in 10 minutes pauses the conversation, until a person writes or it is quiet for 10 minutes. The "must mention me in a group" rule stays. | `AgentsTalkingTest` rewritten: an acknowledgement ends the exchange, a steady day-long exchange is all answered, a burst pauses and resumes. One row per source. |
| Unverified is held | Triage holds an unverified sender who asks for work. | Held right after "who is it", before any model sees the message: an unverified sender never reaches the turn, its tools or the company's knowledge. | Rows in `test_pipeline.py`, `test_trust_chain.py`. |
| An answer to waiting work goes to it (moves into triage, step 8) | `reached()`: console, Slack, Lark (trusted senders). | Called from `handle` for any trusted sender, agents included. | Rows in `test_pipeline.py`. |
| Messages sent together are one session (moves into triage, step 8) | Console only (`gather`: 8 s of quiet, at most 40 s), plus the `still_open` model call for a message that waited. Slack, Lark and agents get one reply per message. | The session router (Phase 7) does it for every source, from the merged incoming stream: no per-source gathering. `still_open` goes. | Every source: three messages under 10 s apart give one turn and one reply, and all three are done. |

## Phase 4: email as a channel

### fleet-host half: `chat/email.ts`

- `ChatProvider` becomes `"slack" | "lark" | "email"`.
- The account is registered by the runtime through `chat/accounts`:
  - `user`: the address,
  - `token`: the mailbox password, the same trust as Slack and Lark tokens on the key socket,
  - `domain`: the IMAP host.
- Each tick it polls `INBOX` over IMAP (library: `imapflow`) for UIDs above the last one seen. The UIDs live in the watch state, like Slack and Lark read positions.
- **Who it's for:** the agent's address is in To or Cc.
- **Skipped:**
  - mail from itself,
  - `Auto-Submitted` other than `no`,
  - `Precedence: bulk/list/junk`,
  - mail with a `List-Id`,
  - mailer-daemon and no-reply senders.
- **Queued item:**
  - `place`: `{uid, folder, messageId, inReplyTo, references, subject, from}`
  - `text`: the body as text, cut to the same limit as `mail.BODY_MAX`
  - `files`: attachment names

### runtime half: `EmailSource`

- **Proof:** re-fetches the raw message by UID over IMAP, then `mail.verify_email` (DKIM) and `email_sender`. DKIM stays on the runtime; fleet-host never judges a sender.
- **Reply:** `mail.send`, extended to set `In-Reply-To`, `References` and a `Re:` subject.
- **Thread key:** `email:<root Message-ID>`.
- **Conversation:** `email:<from address>`, not direct.

### Tests

fleet-host (`chat.test.ts`, with a fake IMAP client):
- new mail is queued once;
- a restart resumes from the stored UID;
- a list or auto-reply mail is skipped;
- mail sent only to someone else is skipped;
- the account is grouped per mailbox.

Runtime (`test_sources.py`, `test_pipeline.py`):
- a DKIM-signed mail from the tenant owner proves to the tenant owner;
- an unsigned mail is unverified and held;
- the reply carries `In-Reply-To`;
- the DKIM fixtures from `test_mailbox_text.py` are reused.

## Phase 5 (fleet-host): one adapter interface

- `ChannelAdapter { provider; poll(accounts, state, deliver) }`.
- `watch.ts` loops over a registry `{slack, lark, email}` instead of two hard-wired maps.
- "+ next channel" means one new file plus one registry line.

**Tests:**
- The existing 66 `chat.test.ts` tests pass unchanged.
- A registry test with a fake adapter: its items reach the right agent's store, and its state is kept.

Phase 5 can run before Phase 4; Phase 4 is then written against the interface. Do it first if both are done by one person.

## Phase 6: the task box, reviewed by whoever gave it

One rule, no special cases: **the giver is the person or agent who asked, and the giver reviews.** The secretary reviews only the tasks it gave. The tenant owner reviews only the tasks the tenant owner gave.

Who the giver is, per source:

| The request came from | Giver recorded on the task | Where the review happens |
|---|---|---|
| Another agent (internal) | `createdByAgentId` = that agent (Phase 2, the normal `POST tasks` path) | the REVIEW item in that agent's inbox (built) |
| The tenant owner in the console | `createdByUserId` = the tenant owner (today) | the console (built) |
| The tenant owner on Slack, Lark or email (proven as the tenant owner) | `createdByUserId` = the tenant owner | the console, and the thread |
| Anyone else on Slack, Lark or email | the person: `{provider, account, email}` from the proof, no platform user | their thread: the hand-in is posted there, and their reply is the review (accept, or reopen with feedback) |

Changes:
- **Backend:**
  - `recordChatTask` stops naming the tenant owner as the giver of every chat task. It takes the giver from the runtime, `giver: {userId}` or `giver: {provider, account, email}`, and sets `createdByUserId` only when the giver is a platform user.
  - Task gets a `giver` field for a person outside the platform.
- **Runtime:**
  - `record_task` passes the giver from the proof (`sender`).
  - Its note stops saying "the owner reviews the result in the console", and says who reviews.
  - On hand-in of a task whose giver is outside the platform, the result is posted in the task's thread. The giver's next message in that thread reaches the turn knowing the task is in review: accept closes it, anything else reopens it with that message as feedback. This reuses the existing `task_note` / REOPEN path that the console uses.
- **Tests:**
  - backend: `recordChatTask` with an tenant owner giver, and with an outside giver (no `createdByUserId`, `giver` kept);
  - runtime:
    - the tenant owner on Slack gives a task: the console review is unchanged;
    - a colleague on Slack gives a task: the hand-in is posted in their thread, "looks good" closes it, "the date is wrong" reopens it with that feedback;
    - an agent gives a task over the internal channel: that agent gets the REVIEW (Phase 2).

## Phase 7: one agent turn with tools

Triage, check, look, the separate reply call, `still_open` and `owners_word` are replaced by **one agent turn**: one model run that answers and acts through tools, the way a person does. The fixed steps before it stay: proof, who is it, shared rules. An unverified sender is held before the turn and never reaches it.

### Triage (step 8): for me? and which session

Triage no longer decides what to do (answer, task, check). It only routes the message, and it never sees a channel: it reads the generic `Incoming` fields only. One module, `agent_runtime/routing.py`, with a `Router` and `Session`s; `grep` finds no provider name in it.
1. **For me?** Only where `group` is true. A small model answers one question: is this message for me at all? No → read, no reply (kept in the place's history). Its examples come from today's triage `none` cases in quiet channels.
2. **Which session?** See "Sessions". A new session starts a turn; otherwise the message joins a running turn or goes to the work it's about.

`triage()`, `reached()` and `feed_thread` are replaced by the router. "An answer to waiting work" moves here from the shared rules (Phase 3).

### The turn (step 9)

- Runs through the tool runner (`TaskLoop`'s inner run) instead of `complete()`. Limit: ≤ 30 steps, $1.
- A plain answer is still one model call: the runner returns on the first answer without tool calls.
- Its prompt is today's reply prompt (cached part + per-message part), without the "note" from triage. "This reply itself has no tools" in `system_prompt` is replaced by the tools it may use.
- A message that waited is marked late in the prompt; the turn decides whether it still needs an answer (`still_open` goes).
- **Context is one memory call**, `memory.context(sender, session, project)`. It returns:
  - the session's history (not the whole place's mixed history);
  - the project (today's `chat_project` heuristics);
  - recall (`working_set`: 8 entries plus links, by words and meaning);
  - the last 3 days with this person (`lately`, trusted senders only).

  The privacy rule lives in this one place: private entries only when the sender is the tenant owner. It replaces assembling `memory.history`, `working_set`, `lately` and `chat_project` separately in each handler. Test: a colleague's context never holds a private entry, whatever the session or project.

The tools, scoped by who is asking (`Scope(private, tools)`, built once in "who is it"):

| Tool | Anyone verified (a colleague, another agent) | The tenant owner |
|---|---|---|
| look up: memory, tasks, the board, mail, connectors | read-only, no private memory | everything, private included |
| the agent's other tools (browser, write tools, …) | no | yes |
| `reply(text)` | yes | yes |
| `no_reply()` | yes | yes |
| `take_on_task(title, criteria, project, due?)` | yes (the giver is the asker, Phase 6) | yes |
| `set_rule(text)`: one of the tenant owner's rules for this agent | no | yes |
| `vouch_for(email, trusted)`: who someone is | no | yes |
| `write_down(title, markdown)`: a knowledge document | no | yes |

The turn ends with `reply` or `no_reply`. Ending without either sends the final text as the reply (console) or nothing (channels), and logs it.

### Sessions

A session is one piece of conversation the agent is in with one sender: a chat turn, a running task, or a question waiting for an answer. It's kept on the computer: `{id, kind: chat | task | question, sender, place, last messages, last_at, running}`. Tasks and questions are sessions too, so a message about them is routed the same way as chat.

**The router**, for each message from the merged stream, in this order:
1. **Linked:** `reply_to` points at a message of an open session → that session.
2. **Relevance:** the sender has open sessions in this place (chats, their tasks, questions asked of them). If there's none, skip to step 3. Otherwise a small model gets the message and each candidate's last few messages and answers which one it's about, or "new". This replaces `reached()` (answers to waiting work), `feed_thread` (messages about a running task), and the turn's guessing whether a late message is still open.
3. **New:** a new chat session.

Routing to a session:
- a chat session that's running → the message joins its turn (below);
- a chat session that's idle → a new turn in that session, with its history;
- a running task → fed into the run (`inner.Feed`), as today;
- a waiting question → the answer, as today (`ask_owner`, QUESTION tasks).

**Messages in a row are one session.**
- Before a turn starts, the sender's messages in that place are held until 8 s of quiet (at most 40 s) and go in as one request. Three messages under 10 s apart are one turn and one reply.
- After it starts, a message routed to it is fed into the running turn (`inner.Feed`, every 5 s). The model sees it at its next step as "they added, just now: …". When one lands as the turn ends, the turn runs again, at most 3 times; after that the next message starts a new turn in the same session.
- Only the session's own sender is routed to it. A turn's tools and memory are scoped to that person: another person never joins it. An unverified sender is held before triage, never routed.

**Running side by side.**
- One turn at a time per session, so its replies never interleave.
- Different sessions run side by side on worker threads, at most 3 turns at once, beside at most one task run. More wait in arrival order.
- The main loop never runs a turn itself: it keeps polling the sources, so follow-ups are seen while a turn runs.

**When a session ends.** A chat session closes after 10 minutes with no message, and that's when its exchange is extracted (Phase 8). A later message starts a new session, which still gets the place's recent history (12 turns) and recall.

**Tests** (`test_routing.py`, all with a fake source, so no channel is involved):
- Three messages under 10 s apart: one turn, one reply, all three done.
- A fourth message 20 s later, while the turn runs: fed, no second turn; the reply covers it.
- A message as the turn ends: the turn runs again and covers it; after 3 reruns, a new turn.
- Another person writes in the same place while a turn runs: not fed; their own session.
- `reply_to` an old message of an idle session: that session, no relevance call.
- Two open sessions (a release chat and a running deploy task); "the staging URL changed to …": the relevance call picks the task, and the run is fed.
- "Also, what's the weather in Hanoi?" with a release chat open: "new", its own session.
- No open sessions: no relevance call.
- Two senders at once: two turns side by side; a fourth turn waits for one of three.
- A session quiet for 10 minutes closes and is extracted once.
- The same table runs once per real source in `test_pipeline.py`, to prove each source fills `place`, `reply_to` and `group` correctly.

### What goes away

- `triage()`, its `check` action and the confidence thresholds.
- `look_into`, the `chat-` ids and `for_owner`'s `chat-` rule (this closes the private-memory leak). A task's `for_owner` stays (a task the tenant owner gave).
- `owners_word` in `main.py`: `vouch_for` calls `TaskLoop.owners_word` directly. The held message is handled again once confirmed (`take_on_checked`, Phase 0).
- `extract(owner=True)` inferring the tenant owner's rules, and `extract(documents=True)` inferring knowledge documents: these become `set_rule` and `write_down`, called only when the agent decides to.
- The task draft model call: `take_on_task`'s arguments are the draft. `record_task` keeps its checks (project, reach, duplicates).

### Tests

- The tenant owner asks for a status: the turn calls a look-up tool and replies with what it found.
- A colleague asks the same: read-only tools only, and no private memory (asserted on the memory call and the tool list).
- A plain question: exactly one model call, no tool run.
- "Thanks!" from another agent: `no_reply`, nothing sent.
- The tenant owner says "from now on, answer in Vietnamese": `set_rule` is called once; a colleague saying the same calls nothing (the tool isn't offered).
- The tenant owner says "yes, Lan is with us": `vouch_for` keeps it, and Lan's held message is handled.
- "Write this down as our deploy checklist": `write_down` uploads one sealed document.
- A request for work: `take_on_task` records it, and the reply says it's taken on.
- A turn that hits 30 steps or $1 stops and replies with what it found so far.
- A message in a busy channel not for the agent: one small model call, no turn.
- `test_quick_look.py`, `OwnersCheckInChatTest` and the triage tests are rewritten to these cases.
- Cost: a no-tool answer makes no more model calls than today (one, instead of triage + reply).

## Phase 8: remember in batches

- Keeping the session (both sides) stays immediate: it's the next turn's history.
- `extract` runs when a session closes (10 minutes with no message, Phase 7), over the whole exchange since the last extraction, not after every message. One extraction per session.
- Kept on disk with the session: the position extracted so far, so a restart neither loses nor repeats an extraction.
- Privacy is decided per exchange, as today: private when the tenant owner talks to the secretary 1:1.
- What must be kept now (rules, vouches, knowledge documents) is kept by the turn's tools (Phase 7), not by extraction.
- Flush: right after an extraction or a tool that changed memory, else every 3 minutes (unchanged).

**Tests:**
- Three messages in one session, then 10 quiet minutes: the session closes, one extraction over all three.
- A message after the extraction: the next extraction covers only the new part.
- A restart between messages: nothing lost, nothing extracted twice.
- The reply never waits on extraction (the reply is sent before any extraction call).

## Phase 9: one planning call for a task, on the large model

Today a task taken from the inbox goes through three model calls before any work starts:
- `clear_and_estimate` (`tasks.py:1193`, small model): clear enough? the estimate, the deadline check, the tools it needs;
- `kind_of_work` (`tasks.py:1367`, small model): do it itself or delegate;
- `delegate` (`tasks.py:1416`, balanced model): the breakdown into parts.

Combining parts that change the same code is decided later still, in `complete_parent`.

They become **one call, `plan(task)`, on the large model** (`choose_model(provider, "reason")`). It runs once per task (again only after a reopen or an answer from the giver). Each of the three calls today sees only part of the picture: the clearness check doesn't know whether it'll be split, and the split doesn't see the estimate. A plan this central to every task is worth the better model; it's one call per task, not per message.

Its answer, one structured object:
- `clear`: true, or `question`: the one question for the giver (the task stays recorded and is refined when the answer comes back, as today);
- `estimate`, `due_ok`;
- `needs`: tools, skills, browser;
- `who`: `itself` or `parts`;
- `parts` (≤ 6): title, criteria, role, size (secretary → PM orders ≤ a week; PM → engineer work items ≤ a day);
- `integration`: whether a last part combines the others, when they change the same code.

The code then acts on it without another model call:
- unclear → a QUESTION to the giver (built);
- itself → the inner run (built);
- parts → `POST tasks` per part, and an integration part, held until the others are done, when `integration` is true. `complete_parent` no longer decides it.

`MAX_WORK_ITEMS` (6) and the delegation chain checks stay in code, not in the prompt.

**Tests:**
- A clear one-person task: one plan call (on the large model), then the inner run. No other model call before the work.
- An unclear task: one plan call, one QUESTION; after the answer, one more plan call.
- A PM task with three parts touching the same service: three work items plus an integration item that waits for them.
- A plan with 8 parts is cut to 6 by the code, and the giver is told.
- A plan whose model call fails: the task is retried as today (lease), nothing is recorded half-way.
- Cost: planning costs one large call instead of two small and one balanced call; the test records both.

## Every box and arrow

Built as planned. Where the code is: `sources.py` (one `Source` per channel), `routing.py` (triage: for me? and which session), `turn.py` (the agent turn and its tools), `main.py` `Agent.receive` (proof → who is it → shared rules → triage), `tasks.py` `plan` and `settle` (Phase 9), `model_adapters.py` (LiteLLM or a provider's own API key behind one interface). Tests: `test_sources.py`, `test_routing.py`, `test_turn.py`, `test_pipeline.py`, `test_planning.py`; `test_pipeline.py` also checks that the flow, the router and the turn name no channel.

| Board element | Status | Phase | Proven by |
|---|---|---|---|
| Console chat → Platform API (store, pointer) | built | — | backend relay tests (existing) |
| Another agent → Platform API | built | — | backend relay tests (existing) |
| Platform API → SQS | built | — | `agent-queue-service` (existing) |
| SQS → Platform API inbox pull → unseal | built | — | `test_main.py` inbox tests (existing) |
| Slack → Slack adapter → fleet-host queue | built, refactor | 5 | `chat.test.ts` |
| Lark → Lark adapter → fleet-host queue | built, refactor | 5 | `chat.test.ts` (p2p included) |
| Email → Email adapter → fleet-host queue (dashed) | new | 4 | `chat.test.ts` email cases |
| + next channel | new | 5 | registry test |
| fleet-host queue → key socket (`chat/messages`, `done`, `failed`) | built | — | `key-socket.test.ts`, `chat.test.ts` |
| Proof: console | built, moved | 1 | `test_sources.py` |
| Proof: agent (always trusted) | new | 2 | `test_sources.py`, `test_pipeline.py` |
| Proof: Slack, Lark (profile email) | built, moved | 1 | `test_sources.py`, existing Slack/Lark tests |
| Proof: email (DKIM) (dashed) | new | 4 | `test_sources.py` |
| Proofs → Who is it (memory, `lookup/*`) | built for console, Slack, Lark | 1, 2, 4 | `test_identity.py`, `test_pipeline.py` |
| Who is it → Shared rules | partial | 3 | `test_pipeline.py` rule rows |
| Shared rules → held (unverified) → `relay/send` up the chain · attention | built (from triage today) | 0, 3 | `test_trust_chain.py` |
| held → handled again once confirmed | uncommitted | 0 | `test_trust_chain.py` |
| Who is it: the tenant owner vouches in chat (`vouch_for`) | new | 7 | Phase 7 tests |
| Shared rules → Triage | built (as today's triage) | 7 | Phase 7 tests |
| Triage: for me? (group channels only) → not for me → none | built (as triage `none`) | 7 | `test_pipeline.py` |
| Triage → a new turn, or joins the running one | new | 7 | Phase 7 tests |
| Agent turn → reply → Send, the way it came | partial (no agent, no email, no tools) | 1, 2, 4, 7 | `test_sources.py` `say` cases |
| Agent turn → `take_on_task` → `POST tasks` → own SQS | built as triage `task` | 1, 6, 7 | `test_tasks.py`, Phase 6 and 7 tests |
| Agent turn → `no_reply` → none | new | 7 | Phase 7 tests |
| Task "reviewed by whoever gave it" | partial | 6 | Phase 6 tests |
| Inside the task: Plan (one call, large model) → unclear · itself · parts | built as three calls | 9 | Phase 9 tests |
| Inside the task: Record the parts, integration part from the plan | built (integration decided in `complete_parent`) | 9 | Phase 9 tests |
| Inside the turn: the session (what triage gave it, more fed in) | partial (console only) | 3, 7 | `test_routing.py` |
| Triage: which session (linked, relevance by a small model, new; 8 s of quiet) | partial (`reached`, task threads, console `gather`) | 3, 7 | `test_routing.py` |
| What was said → The turn: joins the running turn (dashed) | built for task runs only | 2, 7 | `test_routing.py` |
| Inside the turn: Context (one memory call) | built in parts, joined | 7 | existing reply tests, privacy test |
| Inside the turn: the prompt | built | 1 | existing reply tests |
| Inside the turn: tools by who is asking | new | 7 | Phase 7 tests |
| Send → Remember: the session at once | built (per thread) | 1 | `test_memory.py` |
| Remember: extract once per session, when it closes | new | 8 | Phase 8 tests |
| Remember: rules and vouches, knowledge documents from the turn | new | 7 | Phase 7 tests |
| Flush, compact + snapshot → platform storage | built | — | `test_memory.py` |
| Red: model calls (for me?, the turn, task review, extract, compaction) | partly built | — | every model call is faked in tests; one cost test per call in `test_cost.py` |

## Done when

1. All suites are green:
   - `cd apps/agent-runtime && PYTHONPATH=src .venv/bin/python -m unittest discover -s tests`
   - `cd apps/fleet-host && npx vitest run`
   - the backend tests
2. On staging, each of Steve and Lisa:
   - answers one message from each source (console, another agent, Slack DM, Lark p2p, email);
   - answers one status question by looking it up with its tools in the turn;
   - keeps one rule and one vouch from the tenant owner through the tools, and ignores the same from a colleague;
   - records one task from the tenant owner (the tenant owner reviews it) and one from a colleague on Slack (they review it in the thread);
   - holds one message from an unknown sender until it's confirmed.
3. `grep` finds no provider names below `Agent.receive` (`routing.py` and `turn.py` included), and no `triage`, `look_into`, `still_open` or `owners_word` model call in `main.py`.

## Order and size

| Order | Phase | Size |
|---|---|---|
| 1 | Phase 0 | done, needs a commit |
| 2 | Phase 1 | biggest: a refactor with no behaviour change |
| 3 | Phase 7 | right after Phase 1: the steps it replaces are then in one place; the biggest behaviour change |
| 4 | Phase 8 | small, independent of the turn |
| 5 | Phase 2 | small once Phases 1 and 7 are in |
| 6 | Phase 3 | |
| 7 | Phase 5 | |
| 8 | Phase 4 | |
| 9 | Phase 6 | independent, can go anytime |
| 10 | Phase 9 | independent of the message flow, can go anytime |

Each phase is one PR with its tests.
