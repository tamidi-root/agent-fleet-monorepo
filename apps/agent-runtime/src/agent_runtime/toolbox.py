"""Every tool of ours an agent's run may get, declared once with when it is offered (docs/agent-tools-plan.md).

A run says what situation it is in (Situation) and gets its tools from `offered`: no run adds a tool by hand, so a tool is
there wherever its rule holds, whatever the path that started the run. Where a rule doesn't hold, the run is told why
(`withheld`, what describe_tool answers for it), so the agent can say what it can't do here instead of guessing.

The rules speak of the situation: what kind of run it is, who asked, whether the browser can be opened. A tool's helper is
still built where its state lives (Work, Turns); this module only decides which ones a run gets."""

from __future__ import annotations

import re
from collections.abc import Callable
from dataclasses import dataclass, field
from typing import Any

#-- the kinds of run: work on a task, the review of a work item, a check job's run on a task, the smoke test of a deployed
#-- result, and a conversation (a turn: the agent answers what someone wrote)
TASK, REVIEW, CHECK, SMOKE, TURN = "task", "review", "check", "smoke", "turn"
#-- runs nobody is talking in: the agent works on its own and reaches the tenant owner through the console
BACKGROUND = frozenset({TASK, REVIEW, CHECK})
WORKING = BACKGROUND | {TURN}


@dataclass
class Situation:
    """What a run is, as far as its tools go."""

    kind: str
    #-- the agent's Work (tasks.Work): most tools are built there
    work: Any
    #-- the work's task; a turn's pseudo-task
    task: dict
    #-- the connectors the run loads (memory notes which ones it used)
    servers: list[str] = field(default_factory=list)
    #-- the run's working folder (read_file reads there; files sent along are saved there)
    root: str | None = None
    #-- the run has the browser, or may open it
    may_browse: bool = False
    #-- background runs: the workspace screenshots are kept in as evidence
    workspace: Any = None
    #-- a turn: the conversation (turn.Turns, its session, the messages, where they came from, who may do what, its project)
    turns: Any = None
    session: Any = None
    batch: list = field(default_factory=list)
    source: Any = None
    scope: Any = None
    project: str | None = None
    outcome: Any = None
    #-- a smoke test: the deployed result it may reach
    deployed_url: str = ""

    @property
    def first(self) -> Any:
        return self.batch[0] if self.batch else None

    @property
    def owners_word(self) -> bool:
        """A conversation with the tenant owner, proven: what only their word does may be done."""
        return self.kind == TURN and bool(self.scope and self.scope.owner)

    @property
    def secretarys_word(self) -> bool:
        """A conversation with the secretary on the platform: it passes on the tenant owner's word on this agent's work."""
        return self.kind == TURN and self.turns is not None and self.turns.agent.secretarys_word(self.first)

    @property
    def read_only(self) -> bool:
        """A conversation with anyone else: look-ups only, nothing written or changed on their word."""
        return self.kind == TURN and not (self.scope and self.scope.tools == "all")


Rule = Callable[[Situation], "str | None"]


def when(test: Callable[[Situation], bool], reason: str) -> Rule:
    """A rule: offered when `test` holds; otherwise not, for `reason` (said to the agent)."""
    return lambda situation: None if test(situation) else reason


def both(*rules: Rule) -> Rule:
    def rule(situation: Situation) -> str | None:
        return next((reason for check in rules if (reason := check(situation))), None)
    return rule


@dataclass(frozen=True)
class Offer:
    """Some tools built together: `build` makes their helpers, built only when one of them is offered. `rule` decides for
    each of them unless `rules` names one; `names` are the ones known before building (what describe_tool can explain)."""

    names: tuple[str, ...]
    build: Callable[[Situation], list]
    rule: Rule
    rules: dict[str, Rule] = field(default_factory=dict)

    def rule_for(self, name: str) -> Rule:
        return self.rules.get(name, self.rule)


#-- the rules the offers share
working = when(lambda s: s.kind in WORKING, "not in this kind of run")
writes = both(working, when(lambda s: not s.read_only, "not in a conversation with someone other than the tenant owner: look-ups only there"))
background = when(lambda s: s.kind in BACKGROUND,
                  "only in work you do on your own: in a conversation, the person is right there (answer them with your reply)")
owners_word = when(lambda s: s.owners_word, "only on the tenant owner's own word, in a conversation with them")


def kinds(*allowed: str) -> Rule:
    return when(lambda s: s.kind in allowed, "not in this kind of run")


def _hand_over_rule(s: Situation) -> str | None:
    if s.kind in BACKGROUND:
        return None
    if not s.owners_word:
        return "only for the tenant owner: hand your browser over in a conversation with them, or in your work"
    if not s.may_browse:
        return "your browser can't be opened in this conversation (a task of yours has it, or it isn't available)"
    return None


def _turn_channels(s: Situation) -> list:
    channels = getattr(s.turns.agent, "channels", None)
    if not channels or not channels.items:
        return []
    return channels.helpers(s.project, [item["id"] for item in s.turns.agent.knowledge.projects], s.session.app or None, s.root)


def _knowledge(s: Situation) -> list:
    from .memory import ANY_PROJECT

    files = [file for item in s.batch for file in item.attachments] if s.owners_word else None
    return s.work.knowledge_helpers(s.task.get("projectId"), s.work.recall_in(s.task) is ANY_PROJECT, files)


def _jobs_set_here(s: Situation) -> bool:
    return s.kind == TURN and bool(s.source and s.source.jobs_set_here) and all(item.sender is not None and item.sender.trusted for item in s.batch)


def _own_job(s: Situation) -> str:
    return s.source.own_job(s.first) if s.kind == TURN and s.source and s.first is not None else ""


def _chats(s: Situation) -> bool:
    from .turn import owner_only

    chat = getattr(s.turns.agent, "chat", None) if s.turns else None
    return s.kind == TURN and chat is not None and bool(chat.accounts) and owner_only(s.batch)


def _inboxes(s: Situation) -> bool:
    from .turn import owner_only

    mail = getattr(s.turns.agent, "mail", None) if s.turns else None
    return s.kind == TURN and mail is not None and bool(mail.inboxes) and owner_only(s.batch)


def _asked_for(s: Situation) -> dict | None:
    """In a turn: who a message to a teammate is asked for, and where they are answered (asked_for.py)."""
    if s.kind != TURN or s.turns is None or s.first is None or s.source is None:
        return None
    return s.turns.asked_for(s.batch, s.source, s.project)


def _secretary(s: Situation) -> bool:
    agent = getattr(s.work, "agent", None)
    return str((getattr(agent, "config", None) or {}).get("role") or "") == "SECRETARY"


def _project_secrets(s: Situation) -> list:
    from .project_secrets import secretary_helpers

    return secretary_helpers(s.work)


def _screenshot(s: Situation) -> list:
    from .tasks import screenshot_helper

    return [screenshot_helper(s.workspace)] if s.workspace is not None else []


def _smoke(s: Situation) -> list:
    from .tasks import smoke_helper

    return [smoke_helper(s.deployed_url)]


OFFERS: list[Offer] = [
    #-- what the agent knows and keeps
    #-- a run with the terminal (not look-ups only) may name a file in its other working folders: the terminal reads them anyway
    Offer(("read_file",), lambda s: [s.work.file_helper(s.root, wide=not s.read_only)] if s.root else [], working),
    Offer(("memory_search", "recent_search", "memory_write"), lambda s: s.work.memory_helpers(s.task, s.servers), working, {"memory_write": writes}),
    Offer(("knowledge_read", "knowledge_write"), _knowledge, working, {"knowledge_write": writes}),
    Offer(("disclosure_log",), lambda s: s.work.identity_helpers(), writes),
    Offer(("my_profile",), lambda s: [s.work.profile_helper()], writes),
    #-- the platform's tools (read-only by themselves) and the agent's own chat apps, as its bot
    Offer((), lambda s: s.work.platform_helpers(s.task.get("projectId")), working),
    Offer((), lambda s: _turn_channels(s) if s.kind == TURN else s.work.channel_helpers(s.task, s.root), writes),
    #-- a person reached where the runtime knows they are (the agent never needs their chat id), and the chat they want
    Offer(("tell_person",), lambda s: [s.work.tell_person_helper(s.task, s.first.thread if s.kind == TURN and s.first is not None else f"task:{s.task.get('id')}")],
          writes),
    Offer(("prefer_channel",), lambda s: [s.turns.prefer_helper(s.first)],
          both(kinds(TURN), when(lambda s: s.first is not None and s.first.sender is not None and (s.first.sender.owner or s.first.sender.trust in ("verified", "trusted")),
                                 "only for someone you know who they are: their own chat, kept"))),
    #-- any agent talks to any teammate on the internal channel
    Offer(("message_agent",), lambda s: [s.work.message_agent_helper(s.task, run=s.kind in BACKGROUND, root=s.root, asked_for=lambda: _asked_for(s),
                                                               wide=not s.read_only)], working),
    #-- the tenant owner, reached from work the agent does on its own; the browser handed over wherever they can take it
    Offer(("ask_owner", "hand_over_browser", "reply_owner", "request_install"), lambda s: s.work.owner_helpers(), background,
          {"hand_over_browser": _hand_over_rule}),
    #-- what only the tenant owner's word does
    Offer(("set_rule", "vouch_for", "write_down", "telegram_filtered"), lambda s: s.turns.owners_word_helpers(), owners_word),
    #-- the secretary keeps the projects' secrets, on the tenant owner's word (design/project-secrets-plan.md)
    Offer(("project_secret_set", "project_secret_read", "project_secret_remove", "project_secret_list"), _project_secrets,
          both(when(_secretary, "only the secretary keeps the projects' secrets"), owners_word)),
    Offer(("settle_task",), lambda s: [s.turns.settle_helper(s.first)],
          when(lambda s: s.owners_word or s.secretarys_word, "only on the tenant owner's word: theirs, or passed on by the secretary")),
    #-- a conversation: a request taken on as a task, jobs set by whoever may set them here, the job a run is for, the
    #-- tenant owner's inboxes, a verdict on a hand-in waiting for them
    Offer(("take_on_task",), lambda s: [s.turns.take_on_helper(s.first, s.source, s.outcome, s.project)], kinds(TURN)),
    Offer(("add_to_task",), lambda s: [s.turns.add_to_helper(s.first, s.source)], kinds(TURN)),
    #-- a word to them before the reply, and look-ups run beside each other (design/agent-loop-plan.md §2.5, §2.7)
    Offer(("say_now",), lambda s: [s.turns.say_helper(s.batch, s.source, s.outcome, s.root)], kinds(TURN)),
    Offer(("delegate",), lambda s: [s.turns.delegate_helper(s.session, s.project, s.outcome)], owners_word),
    Offer(("set_job", "set_timezone", "list_jobs", "cancel_job"), lambda s: s.turns.job_helpers(s.first, s.source, s.project),
          when(_jobs_set_here, "only for a trusted person, on a channel jobs are set on")),
    Offer(("cancel_job",), lambda s: [s.turns.own_job_helper(_own_job(s))], when(lambda s: bool(_own_job(s)), "only in a job's own run")),
    Offer(("mail_new", "mail_search", "mail_read", "mail_attachment"), lambda s: s.turns.mail_helpers(s.session, s.batch, s.source),
          when(_inboxes, "only for the tenant owner, when you were given their inboxes")),
    Offer(("gchat_new", "gchat_search", "gchat_thread", "gchat_attachment"), lambda s: s.turns.chat_helpers(s.session, s.batch, s.source),
          when(_chats, "only for the tenant owner, when you were given their Google Chat")),
    Offer(("review_handed_in",), lambda s: [s.turns.review_helper(next(item.review for item in s.batch if item.review))],
          when(lambda s: s.kind == TURN and any(item.review for item in s.batch), "only when a hand-in waits for their verdict")),
    #-- work on a task: its thread, its evidence, the check jobs it sets, the reviews a check decides
    Offer(("reply_in_thread",), lambda s: s.work.thread_helpers(s.task, s.root), kinds(TASK, CHECK)),
    Offer(("save_screenshot",), _screenshot, background),
    Offer(("set_check_job", "cancel_job"), lambda s: s.work.check_job_helpers(s.task), kinds(TASK, REVIEW, CHECK)),
    Offer(("decide_review",), lambda s: [s.work.decide_review_helper(s.task, s.workspace)], kinds(CHECK)),
    Offer(("smoke_test",), _smoke, kinds(SMOKE)),
]


def offered(situation: Situation) -> tuple[list, dict[str, str]]:
    """The run's tools, and the ones it doesn't get with why (a name offered by another offer is never withheld). One
    helper per name: the first offer that gives it."""
    helpers: list = []
    withheld: dict[str, str] = {}
    for offer in OFFERS:
        reasons = {name: offer.rule_for(name)(situation) for name in offer.names}
        if offer.names:
            if all(reasons.values()):
                withheld.update(reasons)
                continue
        elif offer.rule(situation):
            continue
        for helper in offer.build(situation):
            reason = reasons[helper.name] if helper.name in reasons else offer.rule_for(helper.name)(situation)
            if reason:
                withheld[helper.name] = reason
            elif all(existing.name != helper.name for existing in helpers):
                helpers.append(helper)
    names = {helper.name for helper in helpers}
    return helpers, {name: reason for name, reason in withheld.items() if name not in names}


def dangling(helpers: list, withheld: dict[str, str]) -> list[tuple[str, str]]:
    """Tools a run gets whose description sends the agent to a tool it doesn't get here: (the tool, the one it names)."""
    return [(helper.name, name) for helper in helpers for name in withheld
            if isinstance(helper.description, str) and re.search(rf"\b{re.escape(name)}\b", helper.description)]
