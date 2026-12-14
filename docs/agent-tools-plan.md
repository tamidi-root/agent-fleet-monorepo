# Agent tools: one place decides which tools a run gets

## Problem

Each kind of run built its tool list by hand: task work, a manager's own part, a review, a check job's run, the smoke test, and a conversation turn. Whether an agent had a tool depended on which path someone had remembered to add it to.

- The tenant owner asked Lisa in the console chat to open Gmail and hand the browser over. `hand_over_browser` existed only in task work, so a chat turn opened the page but could not hand it over.
- Nathan, working on a task, had the tool, but `describe_tool` answered "not one of your tools here" for a loaded tool (fixed in #63).

Two different methods were both called `owner_helpers` (in `Work` and in `Turns`), with different tools in each.

## Design

`apps/agent-runtime/src/agent_runtime/toolbox.py` declares every tool of ours once, as an `Offer`: the tool names, the builder that makes their helpers (still where their state lives, in `Work` or `Turns`), and a rule. A run describes its situation (`Situation`) and calls `offered(situation)`; no run adds a tool by hand.

A situation is:
- the kind of run: `task`, `own_part`, `review`, `check`, `smoke` or `turn`;
- for a turn, who asked (`scope`: the tenant owner, proven, or anyone else) and where (`source`, the batch);
- what the run has: its working folder, a workspace for evidence, whether the browser can be opened (`may_browse`).

A rule returns nothing when the tool is offered, or the reason it isn't. The reasons go to `run_agent` as `withheld`. When the agent asks `describe_tool` or `call_tool` for a withheld tool, it gets the reason and is told not to claim the tool was used.

| Tool(s) | Offered when |
|---|---|
| `read_file`, `memory_search`, `recent_search`, `knowledge_read`, platform tools, `message_agent` | any working run |
| `memory_write`, `knowledge_write`, `disclosure_log`, `my_profile`, chat-app tools, `tell_person` | any working run, except a conversation with someone other than the tenant owner |
| `prefer_channel` | a conversation with the tenant owner or a verified person (their own chat only) |
| `ask_owner`, `reply_owner`, `request_install` | background runs (in a conversation the person is right there) |
| `hand_over_browser` | background runs; a conversation with the tenant owner (any channel: the live view opens in their console chat) when the browser can be opened |
| `set_rule`, `vouch_for`, `write_down`, `telegram_filtered` | a conversation with the tenant owner |
| `take_on_task` | a conversation |
| `set_job`, `set_timezone`, `list_jobs`, `cancel_job` | a conversation with a trusted person, on a channel jobs are set on |
| `cancel_job` (its own) | a job's own run |
| `mail_*` | a conversation with the tenant owner, when the agent was given their inboxes |
| `review_handed_in` | a conversation where a hand-in waits for their verdict |
| `reply_in_thread` | task work, a check |
| `save_screenshot` | background runs |
| `set_check_job`, `cancel_job` | task work, a review, a check |
| `decide_review` | a check |
| `smoke_test` | the smoke test, alone |

Loaded vs listed (`ON_DEMAND`, `Helper.on_demand`) is unchanged: it is a property of the tool, not of the path.

## Guards

`tests/test_toolbox.py` covers three things:

- **The situation table:** each kind of run and each kind of asker, with the tools it must and must not get.
- **The description invariant:** no tool a run gets names, in its real description, a tool the run doesn't get. The runtime also logs any such case (`tools: X names Y, which this run doesn't get`).
- **The withheld-tool answer:** `describe_tool` and `call_tool` explain why the tool isn't available, instead of answering "not one of your tools".

A new tool or a new kind of run is added to the toolbox and to the table; no path is wired by hand.
