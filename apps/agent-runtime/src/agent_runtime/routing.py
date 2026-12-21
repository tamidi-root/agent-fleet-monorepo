"""Triage (step 8): for me? and which session. It only routes; it never sees a channel (it reads `Incoming`'s generic
fields: sender, place, thread, reply_to, group, mentions_me, text).

A session is one piece of conversation the agent is in with one sender:
- a chat: messages answered by agent turns, one turn at a time;
- work: a running task, a question waiting for the sender's answer, a hand-in waiting for an outside giver's review.
  Work sessions are given by the task loop (`work_sessions`); messages routed to one go to `to_work`.

Which session a message joins, in order: the thread it replies in (`reply_to`) when that is an open session of the same
sender; else, when the sender has open sessions (chats in this place, their work anywhere), a small model picks the one
it is about, or "new"; else a new chat session. A chat session that hasn't started its turn takes the sender's next
messages until QUIET_S of quiet (at most GATHER_MAX_S) without asking: messages in a row are one request; once its turn
runs, the sender's next messages there are fed into it. An answer to a question the work waits on gathers the same way:
"change it to X" then "go ahead" a few seconds later is one answer, never a change now and a stray "go ahead" later.
"""

from __future__ import annotations

import threading
import time
import uuid
from collections.abc import Callable
from dataclasses import dataclass, field
from typing import Any

from .sources import Incoming

#-- messages in a row: a turn starts after this long a quiet, or this long after the first at most
QUIET_S = 2
GATHER_MAX_S = 15
#-- an answer to a question the work waits on: a follow-up ("go ahead") often comes a few seconds after, and nothing is
#-- lost by waiting a little longer
ANSWER_QUIET_S = 8
ANSWER_GATHER_MAX_S = 30
#-- a chat session with no message for this long closes (and is then remembered: extraction)
IDLE_CLOSE_S = 600
#-- turns side by side, beside at most one task run
MAX_TURNS = 3
#-- what the relevance call sees of each candidate
CANDIDATE_TURNS = 4


def sender_key(incoming: Incoming) -> str:
    """Who sent it, the same on every channel when the person is known: the owner, an email, or the source's account."""
    sender = incoming.sender
    if sender and sender.owner:
        return "owner"
    if sender and sender.email and sender.known:
        return sender.email
    #-- by the sender's channel (an agent, a console user, a Slack account): one adapter may carry several kinds of sender
    return f"{sender.channel if sender and sender.channel else incoming.provider}:{incoming.account}"


@dataclass
class Session:
    id: str
    sender: str
    place: str
    thread: str
    #-- chat | task | question | review
    kind: str = "chat"
    summary: str = ""
    #-- what reply_to names this session by
    refs: set[str] = field(default_factory=set)
    #-- what was said, both sides: the relevance call's view and the turn's own history
    said: list[tuple[str, str]] = field(default_factory=list)
    last_at: float = 0.0
    #-- messages waiting for its next turn, and those fed to the running one
    pending: list[Incoming] = field(default_factory=list)
    fed: list[Incoming] = field(default_factory=list)
    running: bool = False
    #-- for work sessions: what the task loop needs to act on a message routed there
    target: dict = field(default_factory=dict)
    #-- when the turn's first pending message came, and the last
    first_pending: float = 0.0
    last_pending: float = 0.0
    #-- for remembering it when it closes: when it opened, and who and what it was about (set by the turns)
    started_at: float = 0.0
    owner: bool = False
    project: Any = None
    party: str = ""
    #-- through one of the agent's own apps: the app (its ref) and the projects the conversation may be about; what it
    #-- teaches while its project is unknown is held by the app (design/chat-socket-plan.md §4)
    app: str = ""
    among: list[str] = field(default_factory=list)
    #-- its last turn used the browser: the next one gets it at once (turn.py, design/prompt-cost-plan.md §2)
    browsed: bool = False

    def view(self) -> str:
        lines = [f"{who}: {text[:300]}" for who, text in self.said[-CANDIDATE_TURNS:]]
        head = {"chat": "a conversation", "task": "a task they gave, running now", "question": "a question you asked them, waiting for their answer",
                "review": "your hand-in of a task they gave, waiting for their review"}[self.kind]
        return f"{head}{': ' + self.summary if self.summary else ''}" + ("\n  " + "\n  ".join(lines) if lines else "")


@dataclass
class Answer:
    """Messages in a row that answer a question the work waits on (a work session of kind "question"), gathered before
    the answer is passed on."""

    session: Session
    sender: str
    place: str
    messages: list[Incoming] = field(default_factory=list)
    first_at: float = 0.0
    last_at: float = 0.0


@dataclass
class Route:
    """What triage decided. kind: none (not for me), chat (a chat session: joined, or new), work (a task, question or review)."""

    kind: str
    session: Session | None = None
    why: str = ""


class Router:
    def __init__(self, ask: Callable[[str, str], dict], work_sessions: Callable[[], list[Session]] | None = None,
                 now: Callable[[], float] = time.time, log: Callable[[str], None] = print) -> None:
        #-- the small model, JSON out: ask(system, prompt) -> dict
        self.ask = ask
        self.work_sessions = work_sessions or (lambda: [])
        self.now = now
        self.log = log
        self.sessions: dict[str, Session] = {}
        #-- answers being gathered, by the question's session id
        self.answers: dict[str, Answer] = {}
        self.lock = threading.RLock()

    # -- step 8.1: for me? ----------------------------------------------------------------------------------------

    def for_me(self, incoming: Incoming, linked: bool) -> bool:
        """Only where many people talk, and only when it doesn't mention the agent or answer its own session."""
        if not incoming.group or incoming.mentions_me or linked:
            return True
        try:
            decided = self.ask(
                "You decide whether a message in a group conversation is for an AI teammate.",
                f"In a conversation where many people talk, someone wrote:\n{incoming.text[:2000]}\n\n"
                "Is it for you: a question or request to you, or something you're expected to answer? Not for you: people talking among "
                "themselves, an update or FYI that asks nothing of you, an acknowledgement (\"thanks\", \"ok\"). When unsure, it is for you. "
                'Answer {"for_me": true | false}',
            )
        except Exception as error:  # noqa: BLE001 - when in doubt, it is answered
            self.log(f"triage: for me? not decided ({error}): answered")
            return True
        return decided.get("for_me") is not False

    # -- step 8.2: which session -----------------------------------------------------------------------------------

    def open_for(self, who: str) -> list[Session]:
        with self.lock:
            chats = [s for s in self.sessions.values() if s.sender == who]
        return chats + [s for s in self.work_sessions() if s.sender == who]

    def route(self, incoming: Incoming) -> Route:
        who = sender_key(incoming)
        answering = self.answering(who, incoming.place)
        if answering:
            #-- their next message in a row belongs to the answer they are writing (a change, then "go ahead")
            return Route("work", answering.session, "in a row with an answer")
        mine = self.open_for(who)
        linked = self.linked(incoming, mine)
        if not self.for_me(incoming, bool(linked)):
            return Route("none", why="not for me")
        if linked:
            return self.join(linked, incoming, "linked")
        here = [s for s in mine if s.kind != "chat" or s.place == incoming.place]
        #-- a burst: the chat that hasn't started its turn takes the sender's next message in the same place; once its turn
        #-- runs, the next ones are fed into it (it answers everything they said)
        gathering = next((s for s in here if s.kind == "chat" and not s.running and s.pending), None)
        if gathering:
            return self.join(gathering, incoming, "in a row")
        running = next((s for s in here if s.kind == "chat" and s.running), None)
        if running:
            return self.join(running, incoming, "into the running turn")
        if here and not incoming.group and all(s.kind == "chat" for s in here):
            return self.join(max(here, key=lambda s: s.last_at), incoming, "one to one")
        if here:
            picked = self.relevant(incoming, here)
            if picked:
                return self.join(picked, incoming, "relevant")
        return self.join(self.new(who, incoming), incoming, "new")

    def linked(self, incoming: Incoming, mine: list[Session]) -> Session | None:
        """The open session the message replies in. A thread can hold several (the chat a request came from, and a question
        or a hand-in the work asked there): what waits on their word comes first, since a reply there is most likely it;
        more than one waiting, the model picks among them."""
        if not incoming.reply_to:
            return None
        found = [s for s in mine if incoming.reply_to in s.refs or incoming.reply_to == s.thread]
        waiting = [s for s in found if s.kind in ("question", "review")]
        if len(waiting) > 1:
            return self.relevant(incoming, waiting) or waiting[0]
        return waiting[0] if waiting else found[0] if found else None

    def relevant(self, incoming: Incoming, candidates: list[Session]) -> Session | None:
        listing = "\n".join(f"{index}: {session.view()}" for index, session in enumerate(candidates))
        try:
            decided = self.ask(
                "You keep an AI teammate's conversations apart: each message goes with what it is about.",
                f"Open with this person:\n{listing}\n\nTheir new message:\n{incoming.text[:2000]}\n\n"
                'Which one is it about? A new subject is "new". Answer {"session": <number> | "new"}',
            )
        except Exception as error:  # noqa: BLE001 - a new session is always safe
            self.log(f"triage: which session not decided ({error}): a new one")
            return None
        index = decided.get("session")
        return candidates[index] if isinstance(index, int) and not isinstance(index, bool) and 0 <= index < len(candidates) else None

    def new(self, who: str, incoming: Incoming) -> Session:
        now = self.now()
        session = Session(id=uuid.uuid4().hex[:12], sender=who, place=incoming.place, thread=incoming.thread, refs={incoming.thread}, last_at=now, started_at=now,
                          owner=bool(incoming.sender and incoming.sender.owner))
        with self.lock:
            self.sessions[session.id] = session
        return session

    def join(self, session: Session, incoming: Incoming, why: str) -> Route:
        if session.kind != "chat":
            return Route("work", session, why)
        now = self.now()
        with self.lock:
            session.last_at = now
            session.said.append(("they", incoming.text))
            if incoming.reply_to:
                session.refs.add(incoming.reply_to)
            if session.running:
                session.fed.append(incoming)
            else:
                if not session.pending:
                    session.first_pending = now
                session.pending.append(incoming)
                session.last_pending = now
        return Route("chat", session, why)

    # -- answers to a question the work waits on -------------------------------------------------------------------

    def answering(self, who: str, place: str) -> Answer | None:
        with self.lock:
            return next((a for a in self.answers.values() if a.sender == who and a.place == place), None)

    def gather_answer(self, session: Session, incoming: Incoming) -> None:
        """An answer to a question (session) is held until ANSWER_QUIET_S of quiet (at most ANSWER_GATHER_MAX_S): their
        messages in a row are one answer (answers_ready)."""
        now = self.now()
        with self.lock:
            answer = self.answers.get(session.id)
            if answer is None:
                answer = self.answers[session.id] = Answer(session, sender_key(incoming), incoming.place, first_at=now)
            answer.messages.append(incoming)
            answer.last_at = now

    def answers_ready(self) -> list[Answer]:
        """Answers whose sender has been quiet for ANSWER_QUIET_S (or that waited ANSWER_GATHER_MAX_S): passed on, all their
        messages as one."""
        now = self.now()
        with self.lock:
            ready = [a for a in self.answers.values() if now - a.last_at >= ANSWER_QUIET_S or now - a.first_at >= ANSWER_GATHER_MAX_S]
            for answer in ready:
                del self.answers[answer.session.id]
        return ready

    def chat_for(self, incoming: Incoming) -> Route:
        """A message that is answered in a turn whatever else it is (it answers a question, it is about a hand-in, the task
        it was for just ended): the sender's chat in this place (the newest), else a new one."""
        who = sender_key(incoming)
        with self.lock:
            here = sorted((s for s in self.sessions.values() if s.sender == who and s.place == incoming.place), key=lambda s: s.last_at)
        return self.join(here[-1] if here else self.new(who, incoming), incoming, "answered in a turn")

    # -- turns ---------------------------------------------------------------------------------------------------

    def ready(self, running_turns: int) -> list[tuple[Session, list[Incoming]]]:
        """Chat sessions whose messages have been quiet for QUIET_S (or waited GATHER_MAX_S): their turn starts with them,
        up to MAX_TURNS at once."""
        now = self.now()
        out: list[tuple[Session, list[Incoming]]] = []
        with self.lock:
            waiting = sorted((s for s in self.sessions.values() if s.pending and not s.running), key=lambda s: s.first_pending)
            for session in waiting:
                if running_turns + len(out) >= MAX_TURNS:
                    break
                if now - session.last_pending >= QUIET_S or now - session.first_pending >= GATHER_MAX_S:
                    session.running = True
                    batch, session.pending = session.pending, []
                    out.append((session, batch))
        return out

    def waiting(self) -> bool:
        """A message waits for its turn to start, or an answer is still being gathered."""
        with self.lock:
            return bool(self.answers) or any(s.pending for s in self.sessions.values())

    def take_fed(self, session: Session) -> list[Incoming]:
        with self.lock:
            fed, session.fed = session.fed, []
        return fed

    def turn_ended(self, session: Session, replied: str | None) -> list[Incoming]:
        """The turn is over: what it said is kept for the relevance call; messages fed too late for it start the next turn."""
        with self.lock:
            session.running = False
            if replied:
                session.said.append(("you", replied))
            left, session.fed = session.fed, []
            if left:
                now = self.now()
                session.pending, session.first_pending, session.last_pending = left, now, now
            session.last_at = self.now()
        return left

    def close_idle(self) -> list[Session]:
        """Chat sessions with no message for IDLE_CLOSE_S, and nothing running or waiting: closed (then remembered)."""
        now = self.now()
        with self.lock:
            closing = [s for s in self.sessions.values() if not s.running and not s.pending and now - s.last_at >= IDLE_CLOSE_S]
            for session in closing:
                del self.sessions[session.id]
        return closing

    def watching(self) -> set[str]:
        """The threads with an open chat session: their follow-ups are read before the queue delivers them."""
        with self.lock:
            return {s.thread for s in self.sessions.values()}

    def running_turns(self) -> int:
        with self.lock:
            return sum(1 for s in self.sessions.values() if s.running)

    def snapshot(self) -> list[dict[str, Any]]:
        """What survives a restart: each open chat session's who, where and since when (memory holds what was said)."""
        with self.lock:
            return [{"id": s.id, "sender": s.sender, "place": s.place, "thread": s.thread, "last_at": s.last_at, "refs": sorted(s.refs), "started_at": s.started_at,
                     "owner": s.owner, "project": s.project if isinstance(s.project, str) else None, "party": s.party,
                     **({"app": s.app, "among": list(s.among)} if s.app else {})} for s in self.sessions.values()]

    def restore(self, kept: list[dict[str, Any]]) -> None:
        with self.lock:
            for item in kept:
                try:
                    self.sessions[str(item["id"])] = Session(
                        id=str(item["id"]), sender=str(item["sender"]), place=str(item["place"]), thread=str(item["thread"]), refs=set(item.get("refs") or []),
                        last_at=float(item.get("last_at") or 0), started_at=float(item.get("started_at") or item.get("last_at") or 0), owner=bool(item.get("owner")),
                        project=item.get("project"), party=str(item.get("party") or ""), app=str(item.get("app") or ""),
                        among=[str(project) for project in item.get("among") or []])
                except (KeyError, TypeError, ValueError):
                    continue
