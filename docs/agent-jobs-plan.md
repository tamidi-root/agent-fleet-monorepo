# Agent jobs: recurring work, scheduled on the agent's computer

Board: "Inside an agent job" and the "Agent job" source on the message-flow board (https://claude.ai/artifact/BqYMnpw4ApdELM14C3YDrs).

A job is recurring work someone gives an agent: "every Monday at 9:00, send me the status of the release". Today there is none: a `routine` entry in memory is remembered and never run, and `take_on_task` records it once.

Decisions:
- **The platform only stores the jobs.** It runs nothing on time for an agent: no platform cron fires a job. The table is durable, so a computer that is replaced, or an agent moved to another computer, fetches its jobs again.
- **The agent's computer runs the schedule**, in the runtime's main loop. A due job enters the one message flow (`Agent.receive`) as a message from whoever set it, like any other source.
- **Any verified person may set a job.** They are its giver: the job runs with their scope (tools, memory), and each run's result goes to them.
- **No console view for now.** Jobs are seen and changed by asking the agent (`list_jobs`, `cancel_job`).

## Platform (backend + shared)

**Model `AgentJob`** (`shared/common/src/models/agent-job.ts`, auto-migration):

| Field | In the clear | Notes |
|---|---|---|
| `id`, `tenantId`, `agentId` | yes | deleted with the agent |
| `cron` | yes | 5 fields, minute hour day month weekday |
| `timezone` | yes | IANA name, e.g. `Asia/Ho_Chi_Minh` |
| `giver` | yes | the shape tasks use (`task-giver.ts`): `{userId}`, `{agentId}`, or `{provider, account, email?}` |
| `content` | sealed | for the agent only: what to do, the project, the place to answer in |
| `enabled` | yes | |
| `lastRunAt` | yes | the last slot run (ms); "mark run" moves it forward only |
| `createdAt`, `updatedAt` | yes | |

**Index:** `@Index([["agentId", 1], ["createdAt", 1]])`. Every query on the table, and the index it uses:

| Query | Uses |
|---|---|
| list an agent's jobs, oldest first (`GET /agent-runtime/jobs`) | `agentId, createdAt` |
| count them for the 50-job limit (`POST`) | `agentId` (the index's first field) |
| delete them with the agent | `agentId` |
| read, change or delete one job, always checked against the calling agent | the primary key `id` |
| "mark run": `lastRunAt = slot` where `id` and `lastRunAt < slot` | the primary key `id` |

No other index: nothing looks jobs up by tenant, giver or time. The giver's trust and the due time are judged on the computer, over the agent's own jobs (at most 50).

`Agent.jobsVersion` goes up on every change to the agent's jobs.

**Limits** (in code, not in the prompt): at most 50 jobs per agent; a cron that fires more often than once an hour is refused (each run is a model turn on the company's key).

**Endpoints**, agent-runtime auth, the agent's own jobs only:
- `GET /agent-runtime/jobs` → `{version, jobs}`
- `POST /agent-runtime/jobs` `{cron, timezone, giver, content}` → the job
- `PUT /agent-runtime/jobs/:id` `{cron?, timezone?, enabled?, content?}`
- `DELETE /agent-runtime/jobs/:id`
- `POST /agent-runtime/jobs/:id/run` `{slot}` → `{ran}`: sets `lastRunAt = slot` only where `lastRunAt < slot`. Two computers (during a move) can never both run one slot.

`GET /agent-runtime/config` (read every 5 minutes already) gains `jobsVersion`: a change costs no extra call.

**Work a run takes on** (`POST /agent-runtime/tasks` with `fromJobId`): given by the job's giver, as if they had asked. A member of the company: `createdByUserId`, reviewed in the console. Another agent: `createdByAgentId`, within the chain. A person outside the platform: recorded instead in the thread they set the job in, with them as the giver (the existing thread path).

**Tests** (`apps/backend/test/agent-jobs.test.ts`): create, list, change, delete, each limited to the calling agent; the cron and the limits checked; `run` is taken once per slot and refused for an older one; the version goes up on each change; jobs go with a deleted agent.

## Runtime

**`agent_runtime/jobs.py`**
- `Cron`: parses the 5 fields (`*`, lists, ranges, steps, weekday names) and gives the next and the last slot around a time, in the job's time zone (`zoneinfo`). Written here: a small parser, no new dependency.
- `Schedule`: the jobs on this computer. Fetched at start (a new computer included) and again when `jobsVersion` changes; a change the agent makes itself applies at once.
- `due(now)`: each enabled job whose last slot is after `lastRunAt`. A slot missed while the computer was off runs once, the latest one, and only within 24 hours of it; older ones are skipped.

**In the loop** (`main.py` `step`, beside `take_channels`): `take_jobs()` marks each due job run on the platform first (`POST .../run`); only when `ran` is true does it go on, so a run is never repeated, after a restart included.

**`JobSource`** (`sources.py`), provider `job`:
- `incoming`: id `job:<id>:<slot>`, place and thread `job:<id>` (the runs of one job share a history, so a run sees what the last one said), text: the unsealed instructions with when it was due; not a group, `mentions_me`.
- `prove`: the giver, as "who is it" judges them now (the tenant owner, another agent, or a person by their email). A giver who is no longer trusted: the run is skipped and the job disabled.
- `say`: to the giver: the tenant owner where they are reached (their preferred or last channel, else the console); another agent with a note on the job's internal thread; a person outside the platform in the thread they set the job in (kept, sealed, with the job).
- `done` / `failed`: nothing to ack. A failed run is said to the giver; its slot isn't run again.
- No job is set from a job's own run (`jobs_set_here`).

**Turn tools** (`turn.py`), for anyone verified, checked by the tools themselves and not only by the hold before the turn:
- Offered only when every message in the turn is from a trusted sender (`sender.trusted`: the tenant owner, another agent, a person verified by their channel's email, the tenant owner's word or the chain's). An unverified, suspect or turned-down sender never sees them, on any channel (a Telegram account included until it is confirmed).
- `set_job` checks the asker again when it is called and refuses an asker who isn't trusted, so a mistake upstream can't set a job. A message held until its sender was confirmed may set one once it is replayed (it is verified then).
- `set_job(cron, timezone, what, project?)`: the giver is the asker; checked and sealed, then `POST`.
- `list_jobs()`: the asker's jobs; the tenant owner sees all of the agent's jobs.
- `cancel_job(id)`: the asker's own; the tenant owner may cancel any.

The prompt says a recurring request becomes a job (`set_job`), not a task.

**Tests**
- `test_jobs.py`: cron parsing (every field form, weekday names, time zones and a daylight-saving change); next and last slot; due and missed slots (once, within 24 hours); the schedule fetched again when the version changes.
- `test_sources.py`: `JobSource` incoming, prove (the tenant owner, an agent, a person, a revoked person), say per giver.
- `test_turn.py`: `set_job` gives the asker as giver and refuses an hourly-plus cron; `list_jobs` and `cancel_job` are scoped by asker; the tools are offered to anyone verified, never in a turn with an unverified sender, and `set_job` refuses an untrusted asker even when called.
- `test_pipeline.py`: a due job runs once, through the flow, and its reply goes to the giver; "mark run" refused (another computer ran it): nothing runs; a restart doesn't run it again; a moved agent fetches its jobs and runs the next slot; a revoked giver's job is disabled.

## Polling on the computer

Every poll uses one strategy (`agent_runtime/polling.py`): after an ask that finds nothing, the next waits longer, up to the last step; something found, the next ask is at once; a turn or a task ending brings the next ask within the first step. Each poll has its own `BackoffConfig`:

| Poll | Steps (seconds) | Calls |
|---|---|---|
| the platform inbox | 20, 60, 120, 240, 300 | the platform |
| follow-ups in conversations under way | 10, 20, 60, 120, 300 | the platform |
| the tenant owner's answer to a running task's question | 10, 20, 30, 60 | the platform |
| Slack, Lark and email messages the machine kept | 5, 10, 20, 30 | this computer (key socket) |
| messages fed into a running turn or task | 5 | this process |

## Done when

1. All suites green (runtime, fleet-host, backend).
2. On staging: the tenant owner asks Lisa "every weekday at 9:00, summarise yesterday's tasks for me"; it runs the next morning in the console, once. A colleague on Slack sets one; its result reaches their Slack. Lisa's computer is restarted between two slots: nothing is missed or repeated.

## Order and size

| Order | Part | Size |
|---|---|---|
| 1 | Platform: model, endpoints, `jobsVersion` | small |
| 2 | Runtime: `jobs.py` and the loop | medium |
| 3 | Runtime: `JobSource` and the turn tools | small |
