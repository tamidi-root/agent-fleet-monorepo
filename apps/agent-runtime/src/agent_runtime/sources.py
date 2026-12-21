"""Where messages come from: one `Source` per provider, the runtime half of a channel adapter (docs/message-flow-plan.md).

A source turns its own item into the generic `Incoming`, proves who sent it, says the reply where it came from, and acks it
its own way. Everything after the source (routing.py, the agent turn, memory) reads only the generic fields: provider
names appear in this module and nowhere below Agent.handle.

Generic fields the rest of the runtime reads:
- `sender` (filled by `prove`), `from_agent`
- `place`: an opaque id of where it was said (a DM, a channel, the console chat)
- `thread`: the memory key of the conversation it is in
- `reply_to`: the thread it replies in when the source has threads (a Slack or Lark thread, an
  internal thread, a console message about a task), else None
- `group`, `mentions_me`, `automated`, `text`, `files`, `sent_at`
"""

from __future__ import annotations

import json
import re
import secrets
import threading
import time
from dataclasses import dataclass, field
from typing import TYPE_CHECKING, Any

from .chores import INBOX
from . import gchat, identity, lark, people, slack, telegram
from .fleet import KeySocketError
from .platform import PlatformError
from .uploads import MAX_FILES, SentFile

if TYPE_CHECKING:
    from .main import Agent


def relay_context(tenant_id: str, thread_key: str, dedupe_key: str) -> str:
    return f"{tenant_id}/relay/{thread_key}/{dedupe_key}"


#-- a plain answer to a top-level message in a group chat this many words long or more goes in a thread under it
THREAD_WORDS = 100


def in_thread(incoming: Incoming, text: str, work: bool = False) -> bool:
    """Where a reply goes, the same on every channel: in the thread when the message is in one, or when the turn took work on
    or works a while (`work`); else as a new message, except a long answer in a group chat, which goes in a thread under
    the message so it doesn't fill the chat."""
    if incoming.reply_to or work:
        return True
    return incoming.group and len(text.split()) >= THREAD_WORDS


@dataclass
class Incoming:
    id: str
    provider: str
    place: str
    thread: str
    text: str
    sent_at: int
    files: list[str] = field(default_factory=list)
    #-- files the turn can open (Agent.files_for_model): the console's sealed uploads, an app's files (their `source`)
    attachments: list[dict] = field(default_factory=list)
    reply_to: str | None = None
    group: bool = False
    mentions_me: bool = False
    automated: bool = False
    #-- the agent's own message, seen on its own channel
    from_me: bool = False
    #-- the sender's account on the source, as the source gives it (not proof)
    account: str = ""
    #-- filled by Source.prove
    sender: identity.Sender | None = None
    from_agent: bool = False
    #-- the source's own item: only the source reads it
    raw: dict = field(default_factory=dict)
    #-- what the pipeline adds for the turn: notes (a question it answers, a confirmation just come), a hand-in it reviews
    notes: list[str] = field(default_factory=list)
    review: dict | None = None
    #-- handled again after the team confirmed the sender: the source item was done when it was held
    replayed: bool = False
    #-- when this computer read it (epoch seconds): where the turn's timing log starts (design/agent-loop-plan.md §2.1)
    received_at: float = field(default_factory=time.time)

    @property
    def said(self) -> str:
        return self.text + "".join(f"\n[attached {name}]" for name in self.files)


class Source:
    """The runtime half of one channel adapter."""

    provider = ""
    #-- how a reply is written there
    tone = "Reply in plain text, briefly."
    #-- the platform signed the sender in (the console, another agent): no thread outside the platform to report back in
    signed_in = False
    #-- every message gets an answer, even when the turn ends without reply (the console)
    always_answered = False
    #-- the turn may set recurring jobs from it (not from a job's own run)
    jobs_set_here = True
    #-- the place shows the agent writing its reply (typing), said while a turn answers there
    shows_typing = False
    #-- files go with a message there (say's `files`): the agent's chat apps
    sends_files = False

    def __init__(self, agent: Agent) -> None:
        self.agent = agent

    def own_job(self, incoming: Incoming) -> str:
        """The job whose run this is ("" for any other message): that run may cancel it (a check that found what it
        waited for)."""
        return ""

    def incoming(self, item: dict) -> Incoming | None:
        raise NotImplementedError

    def prove(self, incoming: Incoming) -> identity.Sender:
        raise NotImplementedError

    def say(self, incoming: Incoming, text: str, threaded: bool = True, files: list[SentFile] | None = None) -> None:
        """The reply, where the message was said: in its thread (`threaded`, in_thread decides) or as a new message. A source
        without threads ignores `threaded`. `files` (uploads.read_files) go with it where `sends_files`."""
        raise NotImplementedError

    def message_note(self, incoming: Incoming) -> str:
        """Where the message is, by the source's own ids, for the turn to point at it later (a source with none: "")."""
        return ""

    def done(self, incoming: Incoming) -> None:
        raise NotImplementedError

    def tone_for(self, incoming: Incoming) -> str:
        """How a reply to this message is written (a source whose writers differ answers per message)."""
        return self.tone

    def answers_always(self, incoming: Incoming) -> bool:
        """This message gets an answer even when the turn ends without reply (always_answered)."""
        return self.always_answered

    def shows_typing_for(self, incoming: Incoming) -> bool:
        """The place shows the agent writing its reply to this message (shows_typing)."""
        return self.shows_typing

    def typing(self, on: bool, incoming: Incoming | None = None) -> None:
        """The place shows the agent writing its reply (to `incoming`), or not anymore (shows_typing). Best effort, never
        waited for."""

    def failed(self, incoming: Incoming) -> int:
        """One more failed try; the tries so far (a source that keeps no count answers 1)."""
        return 1

    def later(self, incoming: Incoming, seconds: int) -> None:
        """Back in `seconds`, not counted as a failed try (it waits for AI credit). A source that can't hold a message
        back counts it as a failed try."""
        self.failed(incoming)

    def task_thread(self, incoming: Incoming) -> dict:
        """What a task taken on from this message carries, so the platform knows who gave it and where to report back."""
        raise NotImplementedError

    def report_place(self, incoming: Incoming) -> dict:
        """Where a task taken on from this message reports to its giver when the task itself doesn't say (no thread, not
        the console chat): {"channel", "place", "conversation"} for a new message there, as JSON. {} by default."""
        return {}

    def origin(self, incoming: Incoming) -> dict:
        """Where this message's asker is answered later, when the answer comes from elsewhere (a teammate asked for them,
        asked_for.py): what `answer_at` needs, as plain JSON. {} when they can't be answered later."""
        return {}

    def answer_at(self, origin: dict, text: str) -> None:
        """`text` said to the asker, where `origin` (from `origin`) points."""
        raise NotImplementedError

    def where(self, incoming: Incoming) -> str:
        """Where it was said, in words, for a person reading about it (the trust chain's question)."""
        return self.provider

    def reach(self, incoming: Incoming) -> dict:
        """Where this sender can be reached again on this source (TaskLoop.note_channel)."""
        return {}

    def follow_ups(self, threads: set[str]) -> list[Incoming]:
        """New messages in the given threads that the source can read before its queue delivers them (a source whose
        queue holds back a thread's next message until the first is acked). None by default."""
        return []

    def kept(self, incoming: Incoming) -> dict:
        """The item to keep while its sender is checked, so it can be handled again once they are confirmed (replay). A
        message the platform stores (signed_in) isn't kept here."""
        return {} if self.signed_in else incoming.raw

    def project_hints(self, incoming: Incoming) -> tuple[str | None, dict | None]:
        """What says which project a message is about: the connector it came through, and what it is about (an item's
        own reference), when the source knows."""
        about = incoming.raw.get("about")
        return incoming.raw.get("connector"), about if isinstance(about, dict) else None

    def read_already(self, incoming: Incoming) -> bool:
        """A message a running task already read as an answer to its own question (the source knows)."""
        return False

    def fixed_project(self, incoming: Incoming) -> str | None:
        """The project the place itself is about (a project's team chat): the turn is on it, whoever the agent is. None:
        the turn works it out (Agent.chat_project)."""
        return None

    def party(self, incoming: Incoming) -> str:
        """Who it is from, for the recent-activity layer: "the owner", or "Name <email or account>" (unverified marked)."""
        return self.agent.party(incoming.sender or identity.Sender(self.provider), self.provider, incoming.account)

    def named(self, incoming: Incoming) -> tuple[str, str]:
        """The sender's name and handle as the channel shows them (the people map), for a person reading about them: never
        only an account id."""
        sender = incoming.sender or identity.Sender(self.provider)
        found = identity.binding(self.agent.memory, sender.channel or self.provider, incoming.account) if incoming.account else None
        attrs = found.attrs if found else {}
        return str(attrs.get("name") or ""), str(attrs.get("handle") or "")

    def giver(self, incoming: Incoming) -> dict:
        """Who gives a task taken on from this message, when the platform can't tell from the message itself: a person
        on a channel (they review it in their thread). The tenant owner, and the platform's own senders: nothing to name."""
        sender = incoming.sender or identity.Sender(self.provider)
        if self.signed_in or sender.owner:
            return {}
        return {"giver": {"provider": incoming.provider, "account": incoming.account, **({"email": sender.email} if sender.email else {})}}

    def giving_agent(self, incoming: Incoming) -> str:
        """The agent of the company that gives work taken on from this message (it reviews the hand-in, so it reads the
        task); "" when a person gives it."""
        return ""

    def time_zone(self, incoming: Incoming) -> tuple[str, str]:
        """The sender's IANA time zone as the source itself gives it, and where from; ("", "") when it gives none (the
        agent asks them, and keeps what they say)."""
        return "", ""

    def job_giver(self, incoming: Incoming) -> dict:
        """Who sets a job asked for in this message (they get each run's result): the tenant owner by their user, or a
        person on a channel by their account there."""
        sender = incoming.sender or identity.Sender(self.provider)
        if sender.owner:
            return {"userId": str((getattr(self.agent, "owner", None) or {}).get("id") or "")}
        return {"provider": incoming.provider, "account": incoming.account, **({"email": sender.email} if sender.email else {})}


# -- the platform's relay: the console and other agents ------------------------------------------------------------


class RelaySource(Source):
    """A message stored by the platform and pointed to from the agent's queue (SQS): acked through the inbox once handled,
    its lease kept alive until then (a turn may wait for more messages, then run). A follow-up read before its pointer
    arrives is remembered, so its pointer is only acked."""

    signed_in = True

    def claims(self, message: dict) -> bool:
        """An inbox message this source carries as conversation (the rest are the team's own messages, for the task loop)."""
        raise NotImplementedError

    def __init__(self, agent: Agent) -> None:
        super().__init__(agent)
        #-- message ids handled before their pointer came (read as follow-ups)
        self.handled: set[str] = set()
        #-- the newest message read per thread
        self.seen: dict[str, int] = {}
        #-- messages under way (routed, not done yet) by id, and the keepers of their leases
        self.inflight: dict[str, Incoming] = {}
        self.keepers: dict[str, Any] = {}

    def hold_lease(self, incoming: Incoming) -> None:
        from .tasks import LeaseKeeper

        lease = incoming.raw.get("leaseToken")
        if lease and incoming.id not in self.keepers:
            self.keepers[incoming.id] = LeaseKeeper(self.agent.platform, lease).__enter__()
        self.inflight[incoming.id] = incoming

    def pointer(self, message_id: str, lease: str) -> str:
        """A queue pointer for a message read before it came: "ack" (handled), "held" (under way: acked when it is done), or
        "new"."""
        if message_id in self.handled:
            self.handled.discard(message_id)
            return "ack"
        under_way = self.inflight.get(message_id)
        if under_way:
            under_way.raw["leaseToken"] = lease
            self.hold_lease(under_way)
            return "held"
        return "new"

    def release(self, incoming: Incoming) -> None:
        self.inflight.pop(incoming.id, None)
        keeper = self.keepers.pop(incoming.id, None)
        if keeper:
            keeper.__exit__()

    def opened(self, message: dict) -> dict:
        """The message's content. Another agent signed it with its own key: the team's endorsed keys go with it (TaskLoop.open),
        else the key socket knows only the company's key and this agent's, and refuses it ("Unknown writer")."""
        cfg = self.agent.config
        return self.agent.work.open(message["envelope"], relay_context(cfg["tenantId"], message["threadKey"], message["dedupeKey"])) or {}

    def done(self, incoming: Incoming) -> None:
        self.release(incoming)
        lease = incoming.raw.get("leaseToken")
        if lease:
            self.agent.platform.call("POST", "/agent-runtime/inbox/ack", {"leaseToken": lease})
        else:
            self.handled.add(incoming.id)

    def later(self, incoming: Incoming, seconds: int) -> None:
        self.release(incoming)
        lease = incoming.raw.get("leaseToken")
        if lease:
            self.agent.platform.call("POST", "/agent-runtime/inbox/extend", {"leaseToken": lease, "leaseSeconds": seconds})

    def failed(self, incoming: Incoming) -> int:
        self.release(incoming)
        lease = incoming.raw.get("leaseToken")
        if lease:
            #-- back in a minute (the same pointer: the platform's crash guard counts it)
            try:
                self.agent.platform.call("POST", "/agent-runtime/inbox/extend", {"leaseToken": lease, "leaseSeconds": 60})
            except PlatformError:
                pass
        return 1

    def task_thread(self, incoming: Incoming) -> dict:
        return {"fromMessageId": incoming.id}


class InternalSource(RelaySource):
    """The internal channel (docs/internal-channel-plan.md): every message the platform's relay brings, from a person in
    the console chat or from another agent of the company. One adapter: who wrote is the sender's business (`prove`),
    and every message may carry files as attachments (a message with only a file has empty text)."""

    provider = "internal"
    #-- what another agent sends that is answered in a turn; trust checks and answers, reports and syncs go to the task loop
    CONVERSATION = (None, "note", "feedback")

    def console(self) -> str:
        return f"console:{self.agent.config['agentId']}"

    @staticmethod
    def from_person(incoming: Incoming) -> bool:
        return bool(incoming.raw.get("message", {}).get("fromUserId"))

    def giving_agent(self, incoming: Incoming) -> str:
        message = incoming.raw.get("message") or {}
        return "" if message.get("fromUserId") else str(message.get("fromAgentId") or "")

    def claims(self, message: dict) -> bool:
        if message.get("threadKey") == self.console():
            return bool(message.get("fromUserId"))
        thread = str(message.get("threadKey") or "")
        if not message.get("fromAgentId") or thread.startswith("console:") or team_project(thread):
            return False
        content = self.opened(message) or {}
        if content.get("kind") == "feedback":
            #-- a lesson kept, and answered like any message
            self.agent.chore(INBOX, f"feedback {message.get('id')}", lambda: self.agent.work.keep_feedback(message, content))
        return content.get("kind") in self.CONVERSATION

    def incoming(self, item: dict) -> Incoming | None:
        """An inbox item (`{kind, message, leaseToken}`) or a row read with chat/replies or relay/since."""
        message = item.get("message") or item
        content = self.opened(message)
        sent = int(message.get("createdAt") or 0)
        self.seen[message["threadKey"]] = max(self.seen.get(message["threadKey"], 0), sent)
        files = [file for file in content.get("files") or [] if isinstance(file, dict)][:MAX_FILES]
        text = str(content.get("text") or "").strip()
        raw = {"message": message, "leaseToken": item.get("leaseToken"), "content": content, "files": files}
        if message.get("fromUserId"):
            refs = [ref for ref in content.get("refs") or [] if isinstance(ref, dict)]
            task = next((ref for ref in refs if ref.get("kind") == "task" and ref.get("id")), None)
            about = {"id": str(task["id"]), **({"review": task["review"]} if task.get("review") else {})} if task else None
            replied = next((ref for ref in refs if ref.get("kind") == "reply_message"), None)
            #-- a reply to an earlier message in this chat: what it answers, in the owner's or the agent's words
            notes = [f"The owner's message replies to {'your' if replied.get('fromAgent') else 'their own'} earlier message in this chat: "
                     f"{json.dumps(str(replied.get('text') or '')[:600], ensure_ascii=False)}"] if replied else []
            return Incoming(
                id=str(message["id"]), provider=self.provider, place=message["threadKey"], thread=message["threadKey"],
                text=self.agent.keep_given(text), sent_at=sent, files=[str(f.get("name")) for f in files], attachments=list(files),
                #-- a message written from a task links to that task
                reply_to=f"task:{about['id']}" if about and about.get("id") else None, account=str(message["fromUserId"]),
                raw={**raw, "about": about, "timeZone": str(content.get("timeZone") or "")}, notes=notes,
            )
        #-- a file from another agent is in its folder: fetched through this message (Agent.files_for_model)
        attachments = [{**file, "relay": str(message["id"])} for file in files]
        return Incoming(
            id=str(message["id"]), provider=self.provider, place=f"internal:{message['threadKey']}", thread=message["threadKey"],
            text=text, sent_at=sent, files=[str(f.get("name")) for f in files], attachments=attachments, reply_to=message["threadKey"],
            account=str(message.get("fromAgentId") or ""), mentions_me=True, from_me=message.get("fromAgentId") == self.agent.config.get("agentId"), raw=raw,
        )

    # -- by who wrote: a person in the console, or an agent ------------------------------------------------------------

    def tone_for(self, incoming: Incoming) -> str:
        if self.from_person(incoming):
            return "You are chatting in the Agent Team console. Markdown only where it helps."
        return "You are writing to a teammate agent over the internal channel. Plain text, brief."

    def answers_always(self, incoming: Incoming) -> bool:
        return self.from_person(incoming)

    def shows_typing_for(self, incoming: Incoming) -> bool:
        return self.from_person(incoming)

    def typing(self, on: bool, incoming: Incoming | None = None) -> None:
        """Open consoles show the dots, or stop them. On its own thread: the loop never waits for it, and a console that
        missed the stop lets the dots go by itself (common CHAT_TYPING_TTL_MS)."""
        def send() -> None:
            try:
                self.agent.platform.call("POST", "/agent-runtime/chat/typing", {"typing": on}, timeout=10, retry=False)
            except Exception as error:  # noqa: BLE001 - only the dots are missed
                self.agent.log(f"console: typing not shown ({error})")

        threading.Thread(target=send, name="typing", daemon=True).start()

    def read_already(self, incoming: Incoming) -> bool:
        """The owner's answer to ask_owner: the run that asked read it."""
        if incoming.id in self.agent.work.answered:
            self.agent.work.answered.discard(incoming.id)
            return True
        return False

    def prove(self, incoming: Incoming) -> identity.Sender:
        """The platform signed the writer in: the console's user (the owner's user account is the owner), or an agent."""
        if self.from_person(incoming):
            owner = self.agent.is_owner_user(incoming.account)
            emails = ", ".join(getattr(self.agent, "owner", {}).get("emails") or []) if owner else ""
            return identity.Sender("console", emails, incoming.account, "trusted" if owner else "unverified", owner=owner, how="console",
                                   reason="" if owner else "a console user who isn't the owner")
        member = self.agent.work.member(incoming.account) or {}
        incoming.from_agent = True
        return identity.Sender("agent", str(member.get("email") or ""), incoming.account, "trusted", how="platform",
                               reason=f"the {str(member.get('role') or 'agent').lower().replace('_', ' ')} {member.get('name') or incoming.account}, signed in by the platform")

    def party(self, incoming: Incoming) -> str:
        if self.from_person(incoming):
            return "the owner" if incoming.sender and incoming.sender.owner else "a console user"
        return f"{self.agent.work.name_of(incoming.account)} <{incoming.sender.email if incoming.sender and incoming.sender.email else incoming.account}>"

    def job_giver(self, incoming: Incoming) -> dict:
        return {"userId": incoming.account} if self.from_person(incoming) else {"agentId": incoming.account}

    def time_zone(self, incoming: Incoming) -> tuple[str, str]:
        zone = str(incoming.raw.get("timeZone") or "")
        return (zone, "their browser") if zone else ("", "")

    def say(self, incoming: Incoming, text: str, threaded: bool = True, files: list[SentFile] | None = None) -> None:
        if self.from_person(incoming):
            cfg = self.agent.config
            dedupe = f"reply-{incoming.id}"
            envelope = self.agent.keys.seal_json({"text": text}, relay_context(cfg["tenantId"], incoming.thread, dedupe))
            self.agent.platform.call("POST", "/agent-runtime/relay/send", {"threadKey": incoming.thread, "toAgentIds": [], "toOwner": True, "dedupeKey": dedupe, "envelope": envelope})
            return
        project = str(incoming.raw.get("message", {}).get("projectId") or "") or None
        self.agent.work.send(incoming.account, text, incoming.thread, kind="note", project_id=project)

    def where(self, incoming: Incoming) -> str:
        return "the console chat" if self.from_person(incoming) else f"a message from {self.agent.work.name_of(incoming.account)}"

    def origin(self, incoming: Incoming) -> dict:
        if self.from_person(incoming):
            return {"console": incoming.thread}
        return {"agent": incoming.account, "thread": incoming.thread, "project": str(incoming.raw.get("message", {}).get("projectId") or "")}

    def answer_at(self, origin: dict, text: str) -> None:
        if origin.get("console"):
            cfg = self.agent.config
            thread, dedupe = str(origin["console"]), f"answer-{secrets.token_urlsafe(12)}"
            envelope = self.agent.keys.seal_json({"text": text}, relay_context(cfg["tenantId"], thread, dedupe))
            self.agent.platform.call("POST", "/agent-runtime/relay/send", {"threadKey": thread, "toAgentIds": [], "toOwner": True, "dedupeKey": dedupe, "envelope": envelope})
            return
        self.agent.work.send(str(origin["agent"]), text, str(origin["thread"]), kind="note", project_id=str(origin.get("project") or "") or None)

    def follow_ups(self, threads: set[str]) -> list[Incoming]:
        """New messages in conversations under way: the console's chat (chat/replies; a run asking the owner reads their
        answer itself), and other agents' threads (relay/since)."""
        out: list[Incoming | None] = []
        me = self.agent.config.get("agentId")
        for thread in threads:
            if thread == self.console():
                if self.agent.work.asking:
                    continue
                since = self.seen.get(thread) or int(time.time() * 1000) - 60_000
                try:
                    rows = [m for m in self.agent.work.owner_replies(since) if m.get("threadKey") == thread and int(m.get("createdAt") or 0) > since]
                except PlatformError as error:
                    self.agent.log(f"console: follow-ups not read ({error})")
                    continue
            elif thread in self.seen and not thread.startswith("console:"):
                try:
                    rows = self.agent.platform.call("POST", "/agent-runtime/relay/since", {"threadKey": thread, "after": self.seen[thread]}).get("messages") or []
                except PlatformError as error:
                    self.agent.log(f"internal: follow-ups in {thread} not read ({error})")
                    continue
                rows = [m for m in rows if m.get("fromAgentId") != me]
            else:
                continue
            for message in rows:
                try:
                    out.append(self.incoming(message))
                except (KeySocketError, ValueError, KeyError) as error:
                    self.agent.log(f"internal: a follow-up couldn't be opened ({error}): left for the inbox")
        return [item for item in out if item]


# -- a project's team chat: the company's people and the agents on the project, on the platform's relay ---------------


TEAM_THREAD = "team:"
#-- the team chat's last messages before one the agent answers, read with it: what was said around it
TEAM_CONTEXT = 15
#-- and how far back they are looked for
TEAM_CONTEXT_MS = 24 * 3600 * 1000


def team_project(thread: str) -> str | None:
    """The project of a team chat thread (common teamThread); None for any other thread."""
    return thread[len(TEAM_THREAD):] or None if thread.startswith(TEAM_THREAD) else None


class TeamSource(RelaySource):
    """A project's team chat (design/focus-mode-plan.md §5): one relay thread per project where the company's people (in
    the console's Focus Mode), the secretary, the PM and the engineers talk. A message comes to the agents it @mentions,
    or to the PM when it mentions no one; everyone on the project reads the whole chat. Replies are said in the chat, and
    an @Name in a reply hands it to that teammate."""

    provider = "team"

    def claims(self, message: dict) -> bool:
        return bool(team_project(str(message.get("threadKey") or "")))

    def project_of(self, incoming: Incoming) -> str:
        return team_project(incoming.thread) or ""

    def fixed_project(self, incoming: Incoming) -> str | None:
        return self.project_of(incoming) or None

    def project_hints(self, incoming: Incoming) -> tuple[str | None, dict | None]:
        about = incoming.raw.get("about")
        return None, about if isinstance(about, dict) else None

    @staticmethod
    def from_person(incoming: Incoming) -> bool:
        return bool(incoming.raw.get("message", {}).get("fromUserId"))

    def members(self, project: str) -> list[dict]:
        """Who is on the chat: the secretary, the project's PM and engineers (as the team list knows them)."""
        readers = set(self.agent.work.knowledge_readers(project))
        return [member for member in self.agent.work.team()["members"] if member["id"] in readers]

    def incoming(self, item: dict) -> Incoming | None:
        """An inbox item (`{kind, message, leaseToken}`) or a row read with relay/since."""
        message = item.get("message") or item
        content = self.opened(message)
        thread = str(message["threadKey"])
        sent = int(message.get("createdAt") or 0)
        self.seen[thread] = max(self.seen.get(thread, 0), sent)
        me = self.agent.config.get("agentId")
        files = [file for file in content.get("files") or [] if isinstance(file, dict)][:MAX_FILES]
        text = str(content.get("text") or "").strip()
        mentions = [str(each) for each in message.get("mentionAgentIds") or []]
        refs = [ref for ref in content.get("refs") or [] if isinstance(ref, dict)]
        task = next((ref for ref in refs if ref.get("kind") == "task" and ref.get("id")), None)
        about = {"id": str(task["id"]), **({"review": task["review"]} if task.get("review") else {})} if task else None
        replied = next((ref for ref in refs if ref.get("kind") == "reply_message"), None)
        notes = [f"It replies to an earlier message in the chat: {json.dumps(str(replied.get('text') or '')[:600], ensure_ascii=False)}"] if replied else []
        recent = self.recent(thread, sent, str(message["id"]))
        if recent:
            notes.append("What was said in the team chat just before it, oldest first:\n" + recent)
        return Incoming(
            id=str(message["id"]), provider=self.provider, place=thread, thread=thread, text=self.agent.keep_given(text) if message.get("fromUserId") else text,
            sent_at=sent, files=[str(f.get("name")) for f in files],
            #-- a file is in its writer's folder, or (a person's) in the first agent's the message went to: read through the message
            attachments=[{**file, "relay": str(message["id"])} for file in files],
            reply_to=f"task:{about['id']}" if about else None, group=True,
            #-- it came to this agent: it mentions it, or it mentions no one and the agent is the PM it went to
            mentions_me=me in mentions or (not mentions and me in (message.get("toAgentIds") or [])),
            account=str(message.get("fromUserId") or message.get("fromAgentId") or ""), from_me=message.get("fromAgentId") == me,
            raw={"message": message, "leaseToken": item.get("leaseToken"), "content": content, "files": files, "about": about,
                 "timeZone": str(content.get("timeZone") or "")},
            notes=notes,
        )

    def recent(self, thread: str, before: int, skip: str) -> str:
        """The chat's last messages before one, as lines "Name: text", for the turn (an agent only gets what is for it)."""
        try:
            rows = self.agent.platform.call("POST", "/agent-runtime/relay/since", {"threadKey": thread, "after": max(0, before - TEAM_CONTEXT_MS)}).get("messages") or []
        except PlatformError as error:
            self.agent.log(f"team: the chat before a message not read ({error})")
            return ""
        lines = []
        for row in [row for row in rows if int(row.get("createdAt") or 0) < before and row.get("id") != skip][-TEAM_CONTEXT:]:
            try:
                said = str(self.opened(row).get("text") or "").strip()
            except (KeySocketError, ValueError, KeyError):
                continue
            who = "a person in the console" if row.get("fromUserId") else self.agent.work.name_of(str(row.get("fromAgentId")))
            if said:
                lines.append(f"{who}: {said[:600]}")
        return "\n".join(lines)

    def prove(self, incoming: Incoming) -> identity.Sender:
        """The platform signed the writer in: a person in the console (the owner's user account is the owner), or an agent."""
        if self.from_person(incoming):
            owner = self.agent.is_owner_user(incoming.account)
            emails = ", ".join(getattr(self.agent, "owner", {}).get("emails") or []) if owner else ""
            return identity.Sender("console", emails, incoming.account, "trusted" if owner else "unverified", owner=owner, how="console",
                                   reason="" if owner else "a console user who isn't the owner")
        member = self.agent.work.member(incoming.account) or {}
        incoming.from_agent = True
        return identity.Sender("agent", str(member.get("email") or ""), incoming.account, "trusted", how="platform",
                               reason=f"the {str(member.get('role') or 'agent').lower().replace('_', ' ')} {member.get('name') or incoming.account}, signed in by the platform")

    def tone_for(self, incoming: Incoming) -> str:
        names = ", ".join(f"{member['name']} ({str(member.get('role') or '').lower().replace('_', ' ')})" for member in self.members(self.project_of(incoming))
                          if member["id"] != self.agent.config.get("agentId"))
        return ("You are writing in your project's team chat: the company's people and your teammates on the project read it"
                + (f" ({names})" if names else "") + ". Write @Name only to hand something to a teammate who must act or answer: they get your "
                "message. Markdown only where it helps.")

    def answers_always(self, incoming: Incoming) -> bool:
        return self.from_person(incoming)

    def shows_typing_for(self, incoming: Incoming) -> bool:
        return True

    def typing(self, on: bool, incoming: Incoming | None = None) -> None:
        if incoming is None:
            return

        def send() -> None:
            try:
                self.agent.platform.call("POST", "/agent-runtime/chat/typing", {"typing": on, "threadKey": incoming.thread}, timeout=10, retry=False)
            except Exception as error:  # noqa: BLE001 - only the dots are missed
                self.agent.log(f"team: typing not shown ({error})")

        threading.Thread(target=send, name="typing", daemon=True).start()

    def mentioned(self, project: str, text: str) -> list[str]:
        """The teammates an @Name in the text names (longest names first, so "@Minh Anh" isn't read as "@Minh")."""
        found: list[str] = []
        rest = text
        for member in sorted(self.members(project), key=lambda one: -len(str(one.get("name") or ""))):
            name = str(member.get("name") or "")
            pattern = re.compile(rf"(?<![\w@])@{re.escape(name)}(?!\w)", re.IGNORECASE)
            if name and member["id"] != self.agent.config.get("agentId") and pattern.search(rest):
                found.append(member["id"])
                rest = pattern.sub(" ", rest)
        return found

    def post(self, project: str, thread: str, text: str, also: list[str] | None = None, dedupe: str = "") -> None:
        """Said in the chat, sealed for everyone on it; the teammates it @mentions (and `also`: an agent it answers) get it."""
        cfg = self.agent.config
        dedupe = dedupe or f"team-{secrets.token_urlsafe(12)}"
        readers = [member["id"] for member in self.members(project)]
        mentions = self.mentioned(project, text)
        envelope = self.agent.work.seal({"text": text}, relay_context(cfg["tenantId"], thread, dedupe), readers)
        to = [each for each in dict.fromkeys([*mentions, *(also or [])]) if each != cfg.get("agentId")]
        self.agent.platform.call("POST", "/agent-runtime/relay/send", {
            "threadKey": thread, "projectId": project, "toAgentIds": to, "toOwner": True, "dedupeKey": dedupe, "envelope": envelope,
            **({"mentionAgentIds": mentions} if mentions else {}),
        })

    def say(self, incoming: Incoming, text: str, threaded: bool = True, files: list[SentFile] | None = None) -> None:
        #-- an answer to a teammate goes back to it, mentioned or not
        self.post(self.project_of(incoming), incoming.thread, text, also=[incoming.account] if not self.from_person(incoming) else None, dedupe=f"reply-{incoming.id}")

    def where(self, incoming: Incoming) -> str:
        return "the project's team chat"

    def party(self, incoming: Incoming) -> str:
        if self.from_person(incoming):
            return "the owner" if incoming.sender and incoming.sender.owner else "a console user"
        return f"{self.agent.work.name_of(incoming.account)} <{incoming.sender.email if incoming.sender and incoming.sender.email else incoming.account}>"

    def giving_agent(self, incoming: Incoming) -> str:
        return "" if self.from_person(incoming) else incoming.account

    def job_giver(self, incoming: Incoming) -> dict:
        return {"userId": incoming.account} if self.from_person(incoming) else {"agentId": incoming.account}

    def time_zone(self, incoming: Incoming) -> tuple[str, str]:
        zone = str(incoming.raw.get("timeZone") or "")
        return (zone, "their browser") if zone else ("", "")

    def origin(self, incoming: Incoming) -> dict:
        return {"team": incoming.thread, **({"agent": incoming.account} if not self.from_person(incoming) else {})}

    def answer_at(self, origin: dict, text: str) -> None:
        thread = str(origin["team"])
        self.post(team_project(thread) or "", thread, text, also=[str(origin["agent"])] if origin.get("agent") else None)

    def follow_ups(self, threads: set[str]) -> list[Incoming]:
        """New messages for this agent in team chats under way (relay/since): only those that came to it; the rest of the
        chat is read with the next one that does."""
        out: list[Incoming] = []
        me = self.agent.config.get("agentId")
        for thread in threads:
            if not team_project(thread) or thread not in self.seen:
                continue
            try:
                rows = self.agent.platform.call("POST", "/agent-runtime/relay/since", {"threadKey": thread, "after": self.seen[thread]}).get("messages") or []
            except PlatformError as error:
                self.agent.log(f"team: follow-ups in {thread} not read ({error})")
                continue
            for message in rows:
                if me not in (message.get("toAgentIds") or []):
                    continue
                try:
                    out.append(self.incoming(message))
                except (KeySocketError, ValueError, KeyError) as error:
                    self.agent.log(f"team: a follow-up couldn't be opened ({error}): left for the inbox")
        return [item for item in out if item]


# -- outside channels: the agent's own apps (Slack, Lark) ---------------------------------------------------------


class ChannelSource(Source):
    """A message from outside the platform: its sender is proven by what the channel itself shows."""

    def know_people(self, incoming: Incoming, look_up) -> None:
        try:
            added = look_up([incoming.account, *(incoming.raw.get("mentions") or [])], self.where(incoming), incoming.raw.get("account") or "")
            if added:
                self.agent.log(f"people map: {added} new on {self.provider}")
        except Exception as error:  # noqa: BLE001 - who someone is can be looked up next time; the message still goes on
            self.agent.log(f"people map: {self.provider} not read ({error})")

    #-- the thread a task was given in (its task_thread value): where its progress, questions and hand-in are said

    def thread_of(self, where: dict) -> str:
        """Its memory key (the same as the messages' `thread`)."""
        raise NotImplementedError

    def post_in_thread(self, where: dict, text: str, giver: dict | None = None, files: list[SentFile] | None = None) -> None:
        """The text, then `files` (images and documents, read and checked by uploads.read_files)."""
        raise NotImplementedError

    def post_new(self, where: dict, text: str, conversation: str, files: list[SentFile] | None = None) -> None:
        """The text as a new message in the chat of `where` (never in its thread: what it says isn't about that message),
        kept as the bot's answer in `conversation`: a reply on it goes on with that conversation's memory. `files`: images
        and documents sent with it (uploads.read_files)."""
        raise NotImplementedError


class AppSource(ChannelSource):
    """A message to one of the agent's own apps (channels.py): saved in its chat queue by the app's listener, done (or
    failed) there. The item's `connector` is the app's ref: what is said through it is about its projects only."""

    sends_files = True

    def given(self, text: str) -> str:
        """The message with its secrets kept in the agent's secret store (Agent.keep_given), whoever wrote it."""
        keep = getattr(self.agent, "keep_given", None)
        return keep(text) if callable(keep) else text

    def done(self, incoming: Incoming) -> None:
        self.agent.channels.queue.done(incoming.id)

    def failed(self, incoming: Incoming) -> int:
        return self.agent.channels.queue.failed(incoming.id)

    def later(self, incoming: Incoming, seconds: int) -> None:
        self.agent.channels.queue.later(incoming.id, seconds)

    def app(self, incoming: Incoming) -> str:
        return str(incoming.raw.get("connector") or "")

    def conversation_of(self, item: dict, message: str) -> str:
        """The memory key of the conversation the bot's own message answered in (a thread started on one of its answers goes
        on with that conversation), or ""."""
        channels = getattr(self.agent, "channels", None)
        queue = getattr(channels, "queue", None) if channels is not None else None
        return queue.conversation_of(str(item.get("connector") or ""), message) if queue is not None else ""

    def answered(self, incoming: Incoming, message: str) -> None:
        """The bot's message, sent outside a thread, kept as an answer in this conversation."""
        if message:
            self.agent.channels.queue.answered(self.app(incoming), message, incoming.thread)

    def keep_answer(self, app: str, message: str, conversation: str) -> None:
        if message:
            self.agent.channels.queue.answered(app, message, conversation)

    def attachments(self, item: dict) -> list[dict]:
        """The files of a message, to download through the app it came in on (at most MAX_FILES)."""
        return [{**ref, "source": self.provider, "connector": str(item.get("connector") or "")} for ref in (item.get("fileRefs") or [])[:MAX_FILES]]

    def where_app(self, where: dict) -> str:
        """The app a task's thread is on: its own (`connector`), else the agent's only app of this kind (a task given
        before the apps, on the old shared account, keeps that account's id)."""
        channels = self.agent.channels
        if channels.get(where.get("connector")):
            return str(where["connector"])
        apps = channels.of(self.provider)
        if len(apps) == 1:
            return apps[0].ref
        raise ValueError(f"which {self.provider.capitalize()} app this thread is on isn't known")

    def origin(self, incoming: Incoming) -> dict:
        return {"where": self.reach(incoming)}

    def answer_at(self, origin: dict, text: str) -> None:
        self.post_in_thread(origin["where"], text)


class SlackSource(AppSource):
    provider = "slack"
    tone = "Reply as a Slack message (Slack's mrkdwn: *bold*, _italic_, `code`, no headings or tables), briefly."

    def incoming(self, item: dict) -> Incoming | None:
        place = item["place"]
        in_thread = bool(place.get("threadTs")) and place.get("threadTs") != place.get("ts")
        direct = place.get("channelType") in ("im", "mpim")
        root = place.get("threadTs") or place["ts"]
        #-- a DM's top-level messages are one conversation; a thread is its own, unless it was started on the bot's answer
        thread = (in_thread and self.conversation_of(item, f"{place['channel']}:{root}")) or (
            f"slack:{place['channel']}:{root}" if in_thread or not direct else f"slack:{place['channel']}")
        return Incoming(
            id=item["id"], provider=self.provider, place=f"slack:{place['channel']}",
            thread=thread,
            text=self.given((item.get("text") or "").strip()), sent_at=int(item.get("at") or 0), files=list(item.get("files") or []), attachments=self.attachments(item),
            reply_to=f"slack:{place['channel']}:{root}" if in_thread else None,
            group=place.get("channelType") not in ("im",), mentions_me=item.get("account") in (item.get("mentions") or []),
            account=str(place.get("user") or ""), automated=bool(place.get("bot")), from_me=place.get("user") == item.get("account"), raw=item,
        )

    def token(self, incoming: Incoming) -> str:
        return self.agent.channels.slack_token(self.app(incoming))

    def prove(self, incoming: Incoming) -> identity.Sender:
        """The email Slack shows for the member (verified by Slack)."""
        token = self.token(incoming)
        address = slack.user_email(token, incoming.account)
        self.know_people(incoming, lambda accounts, where, me: people.know_slack(self.agent.memory, token, accounts, where, me))
        return identity.resolve(self.agent.memory, "slack", incoming.account, address)

    def time_zone(self, incoming: Incoming) -> tuple[str, str]:
        zone = slack.user_zone(self.token(incoming), incoming.account)
        return (zone, "their Slack profile") if zone else ("", "")

    def say(self, incoming: Incoming, text: str, threaded: bool = True, files: list[SentFile] | None = None) -> None:
        place = incoming.raw["place"]
        if not threaded:
            self.answered(incoming, f"{place['channel']}:{slack.post(self.token(incoming), place['channel'], None, text)}")
            if files:
                slack.upload_files(self.token(incoming), place["channel"], None, files)
            return
        root = place.get("threadTs") or place["ts"]
        slack.post(self.token(incoming), place["channel"], root, text)
        #-- the bot is in the thread now: a reply there reaches it without a mention
        self.agent.channels.queue.join(self.app(incoming), f"{place['channel']}:{root}")
        if files:
            slack.upload_files(self.token(incoming), place["channel"], root, files)

    def message_note(self, incoming: Incoming) -> str:
        place = incoming.raw["place"]
        return (f"Their message is Slack message ts {place['ts']} in channel {place['channel']}"
                + (f", in the thread ts {place['threadTs']}" if place.get("threadTs") and place["threadTs"] != place["ts"] else "") + ".")

    def task_thread(self, incoming: Incoming) -> dict:
        place = incoming.raw["place"]
        return {"slackThread": {"channel": place["channel"], "threadTs": place.get("threadTs") or place["ts"], "connector": incoming.raw["connector"]}}

    def reach(self, incoming: Incoming) -> dict:
        return self.task_thread(incoming)["slackThread"]

    def thread_of(self, where: dict) -> str:
        return f"slack:{where['channel']}:{where.get('threadTs')}"

    def post_in_thread(self, where: dict, text: str, giver: dict | None = None, files: list[SentFile] | None = None) -> None:
        """In the thread; when the bot isn't in that conversation (a task given before the agent had its own app), to the
        giver directly: member ids are the same for every app in a workspace (design/chat-socket-plan.md §5). Files are
        uploaded to the same place."""
        app = self.where_app(where)
        token = self.agent.channels.slack_token(app)
        channel, thread = where["channel"], where.get("threadTs")
        try:
            slack.post(token, channel, thread, text)
            self.agent.channels.queue.join(app, f"{channel}:{thread}")
        except slack.SlackError as error:
            account = str((giver or {}).get("account") or "") if (giver or {}).get("provider") == "slack" else ""
            if not account or not any(code in str(error) for code in ("not_in_channel", "channel_not_found")):
                raise
            channel, thread = slack.conversation(token, account), None
            slack.post(token, channel, None, text)
        if files:
            slack.upload_files(token, channel, thread, files)

    def post_new(self, where: dict, text: str, conversation: str, files: list[SentFile] | None = None) -> None:
        app = self.where_app(where)
        channel, token = str(where["channel"]), self.agent.channels.slack_token(app)
        self.keep_answer(app, f"{channel}:{slack.post(token, channel, None, text)}", conversation)
        if files:
            slack.upload_files(token, channel, None, files)

    def where(self, incoming: Incoming) -> str:
        return f"Slack channel {incoming.raw['place']['channel']}"


class LarkSource(AppSource):
    provider = "lark"
    tone = "Reply as a Lark message: plain text (Lark shows no markdown), briefly."

    def incoming(self, item: dict) -> Incoming | None:
        place = item["place"]
        direct = place.get("chatType") == "p2p"
        root = place.get("rootId") or place["messageId"]
        in_thread = bool(place.get("rootId")) and place.get("rootId") != place.get("messageId")
        thread = (in_thread and self.conversation_of(item, f"{place['chatId']}:{root}")) or (
            f"lark:{place['chatId']}" if direct and not in_thread else f"lark:{place['chatId']}:{root}")
        return Incoming(
            id=item["id"], provider=self.provider, place=f"lark:{place['chatId']}",
            thread=thread,
            text=self.given((item.get("text") or "").strip()), sent_at=int(item.get("at") or 0), files=list(item.get("files") or []), attachments=self.attachments(item),
            reply_to=f"lark:{place['chatId']}:{root}" if in_thread else None,
            group=not direct, mentions_me=item.get("account") in (item.get("mentions") or []),
            account=str(place.get("user") or ""), from_me=place.get("user") == item.get("account"), raw=item,
        )

    def client(self, incoming: Incoming) -> tuple[str, str]:
        return self.agent.channels.lark_client(self.app(incoming))

    def send(self, app: str, place: dict, text: str) -> None:
        """As the agent's bot, a reply to the message: it stays in its thread."""
        domain, token = self.agent.channels.lark_client(app)
        lark.reply(domain, token, place["messageId"], text)
        self.agent.channels.queue.join(app, f"{place['chatId']}:{place.get('rootId') or place['messageId']}")

    def prove(self, incoming: Incoming) -> identity.Sender:
        domain, token = self.client(incoming)
        address = lark.user_email(domain, token, incoming.account)
        self.know_people(incoming, lambda accounts, where, me: people.know_lark(self.agent.memory, domain, token, accounts, where, me))
        return identity.resolve(self.agent.memory, "lark", incoming.account, address)

    def say(self, incoming: Incoming, text: str, threaded: bool = True, files: list[SentFile] | None = None) -> None:
        place = incoming.raw["place"]
        domain, token = self.client(incoming)
        if threaded:
            self.send(self.app(incoming), place, text)
            for file in files or []:
                lark.reply_file(domain, token, place["messageId"], file)
            return
        sent = lark.send(domain, token, place["chatId"], text)
        self.answered(incoming, f"{place['chatId']}:{sent}")
        for file in files or []:
            lark.reply_file(domain, token, sent, file)

    def message_note(self, incoming: Incoming) -> str:
        place = incoming.raw["place"]
        return f"Their message is Lark message {place['messageId']} in chat {place['chatId']}."

    def task_thread(self, incoming: Incoming) -> dict:
        place = incoming.raw["place"]
        return {"larkThread": {"chatId": place["chatId"], "rootId": place.get("rootId") or place["messageId"], "connector": incoming.raw["connector"]}}

    def reach(self, incoming: Incoming) -> dict:
        return self.task_thread(incoming)["larkThread"]

    def thread_of(self, where: dict) -> str:
        return f"lark:{where['chatId']}:{where.get('rootId')}"

    def post_in_thread(self, where: dict, text: str, giver: dict | None = None, files: list[SentFile] | None = None) -> None:
        """A reply to the message the work was given in: it lands where they asked; files after it, each a reply too. A
        Lark person's ids differ per app, so a task given before the agent had its own app can't be followed there (its
        giver is reached elsewhere)."""
        if not self.agent.channels.get(where.get("connector")):
            raise ValueError("this Lark thread was on the old shared app: the agent's own app can't reach it")
        app = str(where["connector"])
        self.send(app, {"chatType": "group", "chatId": where["chatId"], "messageId": where["rootId"]}, text)
        if files:
            domain, token = self.agent.channels.lark_client(app)
            for file in files:
                lark.reply_file(domain, token, str(where["rootId"]), file)

    def post_new(self, where: dict, text: str, conversation: str, files: list[SentFile] | None = None) -> None:
        if not self.agent.channels.get(where.get("connector")):
            raise ValueError("this Lark chat was on the old shared app: the agent's own app can't reach it")
        app = str(where["connector"])
        domain, token = self.agent.channels.lark_client(app)
        sent = lark.send(domain, token, str(where["chatId"]), text)
        self.keep_answer(app, f"{where['chatId']}:{sent}", conversation)
        for file in files or []:
            lark.reply_file(domain, token, str(sent), file)

    def where(self, incoming: Incoming) -> str:
        return "a direct chat on Lark" if incoming.raw["place"].get("chatType") == "p2p" else "a Lark group chat"


class TelegramSource(AppSource):
    """A message to the agent's Telegram bot (§11): its sender shows no email, so who they are is only what the tenant owner
    or the chain said of the account (identity.resolve); until then they are unverified and asked about up the chain."""

    provider = "telegram"
    tone = "Reply as a Telegram message: plain text (Telegram here shows no markdown), briefly."

    def incoming(self, item: dict) -> Incoming | None:
        from .telegram_bot import thread_key

        place = item["place"]
        direct = place.get("chatType") == "private"
        in_chain = not direct and (bool(place.get("topicId")) or bool(place.get("replyTo")))
        thread = (in_chain and not place.get("topicId") and place.get("rootId") and self.conversation_of(item, f"{place['chatId']}:{place['rootId']}")) or thread_key(place)
        return Incoming(
            id=item["id"], provider=self.provider, place=f"tg:{place['chatId']}", thread=thread,
            text=self.given((item.get("text") or "").strip()), sent_at=int(item.get("at") or 0), files=list(item.get("files") or []), attachments=self.attachments(item),
            reply_to=thread if in_chain else None, group=not direct, mentions_me=item.get("account") in (item.get("mentions") or []),
            account=str(place.get("user") or ""), from_me=place.get("user") == item.get("account"), raw=item,
        )

    def token(self, app: str) -> str:
        return self.agent.channels.telegram_token(app)

    def prove(self, incoming: Incoming) -> identity.Sender:
        """No email to prove it: the account is who the tenant owner or the chain said it is, else unverified."""
        place = incoming.raw["place"]
        self.know_people(incoming, lambda accounts, where, me: int(identity.map_account(
            self.agent.memory, "telegram", incoming.account, str(place.get("userName") or ""), "", where,
            extra={"handle": str(place["userHandle"])} if place.get("userHandle") else None)))
        return identity.resolve(self.agent.memory, "telegram", incoming.account)

    def named(self, incoming: Incoming) -> tuple[str, str]:
        place = incoming.raw.get("place") or {}
        return str(place.get("userName") or ""), str(place.get("userHandle") or "")

    def send(self, app: str, chat: str, text: str, root: str | None, topic: str | None) -> None:
        """As the agent's bot: in a direct chat a new message; in a group a reply to the chain's first message (in its
        topic), remembered as part of the chain so a reply to it reaches the agent."""
        direct = not chat.startswith("-")
        sent = telegram.send(self.token(app), chat, text, None if direct else root, topic)
        if sent and not direct:
            self.agent.channels.queue.link(app, f"{chat}:{sent}", root or sent)

    def send_files(self, app: str, chat: str, files: list[SentFile] | None, root: str | None, topic: str | None) -> None:
        """Files after a message, as send does: in a group each a reply in the chain, remembered as part of it."""
        if not files:
            return
        direct = not chat.startswith("-")
        for message in telegram.send_files(self.token(app), chat, files, None if direct else root, topic):
            if not direct:
                self.agent.channels.queue.link(app, f"{chat}:{message}", root or message)

    def say(self, incoming: Incoming, text: str, threaded: bool = True, files: list[SentFile] | None = None) -> None:
        place = incoming.raw["place"]
        if threaded or place.get("chatType") == "private":
            root = place.get("rootId") or place["messageId"]
            self.send(self.app(incoming), place["chatId"], text, root, place.get("topicId"))
            self.send_files(self.app(incoming), place["chatId"], files, root, place.get("topicId"))
            return
        sent = telegram.send(self.token(self.app(incoming)), place["chatId"], text, None, place.get("topicId"))
        if sent:
            self.answered(incoming, f"{place['chatId']}:{sent}")
        if files:
            telegram.send_files(self.token(self.app(incoming)), place["chatId"], files, None, place.get("topicId"))

    def task_thread(self, incoming: Incoming) -> dict:
        place = incoming.raw["place"]
        return {"telegramThread": {"chatId": place["chatId"], "rootId": place.get("rootId") or place["messageId"],
                                   **({"topicId": place["topicId"]} if place.get("topicId") else {}), "connector": incoming.raw["connector"]}}

    def reach(self, incoming: Incoming) -> dict:
        return self.task_thread(incoming)["telegramThread"]

    def thread_of(self, where: dict) -> str:
        from .telegram_bot import thread_key

        chat = str(where["chatId"])
        return thread_key({"chatId": chat, "chatType": "group" if chat.startswith("-") else "private", "messageId": where.get("rootId"),
                           "rootId": where.get("rootId"), **({"topicId": where["topicId"]} if where.get("topicId") else {})})

    def post_in_thread(self, where: dict, text: str, giver: dict | None = None, files: list[SentFile] | None = None) -> None:
        app, chat = self.where_app(where), str(where["chatId"])
        root, topic = str(where.get("rootId") or "") or None, where.get("topicId")
        self.send(app, chat, text, root, topic)
        self.send_files(app, chat, files, root, topic)

    def post_new(self, where: dict, text: str, conversation: str, files: list[SentFile] | None = None) -> None:
        app, chat = self.where_app(where), str(where["chatId"])
        sent = telegram.send(self.token(app), chat, text, None, where.get("topicId"))
        #-- a direct chat has no reply chains: a reply there is the chat's own conversation
        if sent and chat.startswith("-"):
            self.keep_answer(app, f"{chat}:{sent}", conversation)
        if files:
            telegram.send_files(self.token(app), chat, files, None, where.get("topicId"))

    def where(self, incoming: Incoming) -> str:
        place = incoming.raw["place"]
        if place.get("chatType") == "private":
            return "a direct chat on Telegram"
        return f"the Telegram group {place['chatTitle']}" if place.get("chatTitle") else "a Telegram group"


class GoogleChatSource(AppSource):
    """A message to the agent's Google Chat app (§13): a direct message or an @mention in a space (Chat sends nothing else).
    Its sender's email comes with the event, from the organization's own directory, so they are proven as on Slack."""

    provider = "gchat"
    tone = "Reply as a Google Chat message (Chat's markup: *bold*, _italic_, `code`, no headings or tables), briefly."

    def incoming(self, item: dict) -> Incoming | None:
        from .gchat_bot import thread_key

        place = item["place"]
        direct = place.get("spaceType") == "DIRECT_MESSAGE"
        thread = (not direct and place.get("threadReply") and place.get("thread") and self.conversation_of(item, str(place["thread"]))) or thread_key(place)
        return Incoming(
            id=item["id"], provider=self.provider, place=f"gc:{place['space'].rsplit('/', 1)[-1]}", thread=thread,
            text=self.given((item.get("text") or "").strip()), sent_at=int(item.get("at") or 0), files=list(item.get("files") or []), attachments=self.attachments(item),
            reply_to=thread if not direct and place.get("threadReply") else None, group=not direct, mentions_me=True,
            account=str(place.get("user") or ""), raw=item,
        )

    def auth(self, app: str) -> gchat.AppAuth:
        return self.agent.channels.gchat_auth(app)

    def prove(self, incoming: Incoming) -> identity.Sender:
        """The email Chat gives for the sender (the organization's directory); none (a guest whose email is hidden):
        who the tenant owner or the chain said the account is, else unverified."""
        place = incoming.raw["place"]
        address = str(place.get("userEmail") or "")
        self.know_people(incoming, lambda accounts, where, me: int(identity.map_account(
            self.agent.memory, "gchat", incoming.account, str(place.get("userName") or ""), address, where)))
        return identity.resolve(self.agent.memory, "gchat", incoming.account, address)

    def named(self, incoming: Incoming) -> tuple[str, str]:
        place = incoming.raw.get("place") or {}
        return str(place.get("userName") or ""), str(place.get("userEmail") or "")

    def say(self, incoming: Incoming, text: str, threaded: bool = True, files: list[SentFile] | None = None) -> None:
        place = incoming.raw["place"]
        direct = place.get("spaceType") == "DIRECT_MESSAGE"
        auth = self.auth(self.app(incoming))
        _, thread = gchat.send(auth, place["space"], text, place.get("thread") if threaded and not direct else None, self.attach(auth, place["space"], files))
        if not threaded and not direct and thread:
            self.answered(incoming, thread)

    def task_thread(self, incoming: Incoming) -> dict:
        place = incoming.raw["place"]
        direct = place.get("spaceType") == "DIRECT_MESSAGE"
        return {"googleChatThread": {"space": place["space"], **({"thread": place["thread"]} if place.get("thread") and not direct else {}),
                                     "rootId": place["messageId"], "connector": incoming.raw["connector"]}}

    def reach(self, incoming: Incoming) -> dict:
        return self.task_thread(incoming)["googleChatThread"]

    def thread_of(self, where: dict) -> str:
        from .gchat_bot import thread_key

        thread = str(where.get("thread") or "")
        return thread_key({"space": str(where["space"]), "spaceType": "SPACE" if thread else "DIRECT_MESSAGE", **({"thread": thread} if thread else {})})

    def attach(self, auth: gchat.AppAuth, space: str, files: list[SentFile] | None) -> list[dict] | None:
        """The files uploaded to the space, as the attachments of a message. When Chat refuses an upload as the app, the
        text still goes (without the rest)."""
        attached = []
        for file in files or []:
            try:
                attached.append(gchat.upload(auth, space, file))
            except gchat.GoogleChatError as error:
                self.agent.log(f"gchat: {file.name} wasn't uploaded ({error})")
                break
        return attached or None

    def post_in_thread(self, where: dict, text: str, giver: dict | None = None, files: list[SentFile] | None = None) -> None:
        """In the thread the work was given in (a direct message: the conversation); files uploaded with it."""
        auth = self.auth(self.where_app(where))
        space, thread = str(where["space"]), str(where.get("thread") or "") or None
        gchat.send(auth, space, text, thread, self.attach(auth, space, files))

    def post_new(self, where: dict, text: str, conversation: str, files: list[SentFile] | None = None) -> None:
        app = self.where_app(where)
        auth, space = self.auth(app), str(where["space"])
        #-- a direct message has no threads: a reply there is the conversation's own
        _, thread = gchat.send(auth, space, text, None, self.attach(auth, space, files))
        if where.get("thread") and thread:
            self.keep_answer(app, thread, conversation)

    def where(self, incoming: Incoming) -> str:
        place = incoming.raw["place"]
        if place.get("spaceType") == "DIRECT_MESSAGE":
            return "a direct message on Google Chat"
        return f"the Google Chat space {place['spaceTitle']}" if place.get("spaceTitle") else "a Google Chat space"


class JobSource(Source):
    """A job that is due, as a message from whoever set it (docs/agent-jobs-plan.md). Its proof is the giver kept with the
    job, judged now as "who is it" judges anyone; the result goes to them: the tenant owner where they are reached (the
    console, or their channel), another agent on the internal channel, a person in the thread they set the job in. The
    runs of one job share a history (thread `job:<id>`), so a run sees what the last one said."""

    provider = "job"
    signed_in = True
    jobs_set_here = False
    tone = "Write the result for the person who set this job, briefly; plain text unless it is going to the console."

    def incoming(self, item: dict) -> Incoming | None:
        job, slot, opened = item["job"], int(item["slot"]), item["opened"]
        giver = job.giver
        when = time.strftime("%a %d %b %Y %H:%M UTC", time.gmtime(slot / 1000))
        text = (f"A job you were given is due now (schedule `{job.cron}`, {job.timezone}; this run is for {when}). What to do:\n"
                f"{str(opened.get('what') or '').strip()}")
        if getattr(job, "task_id", ""):
            text += f"\n\nThis job checks on your task {job.task_id}: once what it checks for is over, cancel it (cancel_job)."
        account = str(giver.get("userId") or giver.get("agentId") or giver.get("account") or "")
        return Incoming(id=f"job:{job.id}:{slot}", provider=self.provider, place=f"job:{job.id}", thread=f"job:{job.id}", text=text, sent_at=slot,
                        account=account, mentions_me=True, raw={"job": job.id, "slot": slot, "giver": giver, "opened": opened, "timezone": job.timezone})

    def job_giver(self, incoming: Incoming) -> dict:
        return dict(incoming.raw["giver"])

    def own_job(self, incoming: Incoming) -> str:
        return str(incoming.raw.get("job") or "")

    def time_zone(self, incoming: Incoming) -> tuple[str, str]:
        return str(incoming.raw.get("timezone") or ""), "the job's time zone"

    def prove(self, incoming: Incoming) -> identity.Sender:
        giver = incoming.raw["giver"]
        if giver.get("userId"):
            owner = self.agent.is_owner_user(str(giver["userId"]))
            emails = ", ".join((getattr(self.agent, "owner", None) or {}).get("emails") or []) if owner else ""
            sender = identity.Sender("console", emails, str(giver["userId"]), "trusted" if owner else "unverified", owner=owner, how="job",
                                     reason="the owner set this job" if owner else "a console user who isn't the owner set this job")
        elif giver.get("agentId") and giver["agentId"] == self.agent.config.get("agentId"):
            #-- a check job the agent set on itself, on one of its tasks
            incoming.from_agent = True
            sender = identity.Sender("agent", str(self.agent.config.get("email") or ""), str(giver["agentId"]), "trusted", how="job",
                                     reason="you set this job yourself, to check on your work")
        elif giver.get("agentId"):
            member = self.agent.work.member(str(giver["agentId"]))
            incoming.from_agent = True
            sender = identity.Sender("agent", str((member or {}).get("email") or ""), str(giver["agentId"]), "trusted" if member else "unverified", how="platform",
                                     reason=f"{(member or {}).get('name') or 'an agent'} set this job" if member else "the agent that set this job is gone")
        else:
            sender = identity.resolve(self.agent.memory, str(giver.get("provider") or ""), str(giver.get("account") or ""))
        if sender.trust != "trusted":
            #-- no longer someone it works for: the job stops, and this run is left
            self.agent.log(f"job {incoming.raw['job']}: its giver isn't trusted now ({sender.reason or sender.trust}); paused")
            self.agent.pause_job(str(incoming.raw["job"]))
            incoming.automated = True
        return sender

    def say(self, incoming: Incoming, text: str, threaded: bool = True, files: list[SentFile] | None = None) -> None:
        giver, opened = incoming.raw["giver"], incoming.raw["opened"]
        if giver.get("agentId") and giver["agentId"] == self.agent.config.get("agentId"):
            #-- a check job on its own task: what a run found is acted on in the run; there is no one to tell
            self.agent.log(f"job {incoming.raw['job']}: {text[:200]}")
            return
        if giver.get("agentId"):
            self.agent.work.send(str(giver["agentId"]), text, incoming.thread, kind="note", project_id=opened.get("project"))
            return
        if giver.get("userId"):
            if report := self.report_place(incoming):
                #-- where the owner last wrote is only which chat reaches them: a run's result is about the job, not about
                #-- that message, so it goes as a new message, and a reply on it goes on with the job's runs
                try:
                    self.agent.sources[report["channel"]].post_new(report["place"], text, report["conversation"])
                    return
                except (slack.SlackError, lark.LarkError, telegram.TelegramError, gchat.GoogleChatError, ValueError, OSError) as error:
                    #-- never lost: the console reaches the owner
                    self.agent.log(f"job {incoming.raw['job']}: not sent to {report['channel']} ({error}); to the console instead")
            thread = f"console:{self.agent.config['agentId']}"
            dedupe = f"reply-{incoming.id}"
            envelope = self.agent.keys.seal_json({"text": text}, relay_context(self.agent.config["tenantId"], thread, dedupe))
            self.agent.platform.call("POST", "/agent-runtime/relay/send", {"threadKey": thread, "toAgentIds": [], "toOwner": True, "dedupeKey": dedupe, "envelope": envelope})
            return
        #-- a person outside the platform: in the thread they set the job in
        where = opened.get("thread") or {}
        found = next(((self.agent.sources[kind], where[key]) for key, kind in THREAD_FIELDS if isinstance(where.get(key), dict)), None)
        if not found:
            raise ValueError("where to answer this job's giver isn't known")
        found[0].post_in_thread(found[1], text)

    def report_place(self, incoming: Incoming) -> dict:
        """The tenant owner's job: the chat its runs' results go to (where the owner is reached), and so does the report
        of a task a run takes on: never the console when the job's results go to a chat."""
        if not incoming.raw["giver"].get("userId"):
            return {}
        channel, place = self.agent.work.reach_of("owner")
        if channel in ("slack", "lark", "telegram", "gchat") and place:
            return {"channel": channel, "place": place, "conversation": incoming.thread}
        return {}

    def message_note(self, incoming: Incoming) -> str:
        """Where the run's reply goes: the runtime delivers it (say). Told, so the run writes it and never sends it itself with
        a post tool, for which it has no chat id (a 7am summary once arrived on Telegram saying it couldn't be sent there)."""
        giver = incoming.raw["giver"]
        tail = " Just write it: never send it yourself with a post tool."
        if giver.get("agentId") and giver["agentId"] == self.agent.config.get("agentId"):
            return "This job checks on your own work: nobody reads your reply, so act on what you find in this run."
        if giver.get("agentId"):
            return f"Your reply goes to {self.agent.work.name_of(str(giver['agentId']))}, who set this job, on the platform." + tail
        if giver.get("userId"):
            channel, place = self.agent.work.reach_of("owner")
            where = CHANNEL_NAMES.get(channel) if place else None
            return (f"Your reply is delivered to the tenant owner, who set this job, as a message in their {where} chat with you"
                    if where else "Your reply is delivered to the tenant owner, who set this job, in the console chat") + "." + tail
        where = next((CHANNEL_NAMES[kind] for key, kind in THREAD_FIELDS if isinstance((incoming.raw["opened"].get("thread") or {}).get(key), dict)), "")
        return (f"Your reply is delivered to the person who set this job, in the {where} thread they set it in." if where
                else "Your reply is delivered to the person who set this job.") + tail

    def done(self, incoming: Incoming) -> None:
        #-- marked run on the platform before it started: nothing to ack. Where it stopped reading mail is kept now
        #-- that the run succeeded (docs/agent-mail-plan.md)
        save = getattr(self.agent, "save_job_state", None)
        if callable(save):
            save(str(incoming.raw.get("job") or ""))

    def failed(self, incoming: Incoming) -> int:
        """The slot was taken: it isn't run again. Its giver hears so. Where it got to reading mail isn't kept: the next
        run reads those mails again rather than missing them."""
        drop = getattr(self.agent, "drop_job_state", None)
        if callable(drop):
            drop(str(incoming.raw.get("job") or ""))
        try:
            self.say(incoming, "This time the scheduled job didn't run (something went wrong on my side); it runs again at its next time.")
        except Exception as error:  # noqa: BLE001 - logged; the next run goes on
            self.agent.log(f"job {incoming.raw['job']}: its giver wasn't told of a failed run ({error})")
        return 3

    def origin(self, incoming: Incoming) -> dict:
        opened = incoming.raw["opened"]
        return {"id": incoming.id, "thread": incoming.thread, "job": incoming.raw["job"], "giver": dict(incoming.raw["giver"]),
                "opened": {key: opened[key] for key in ("project", "thread") if key in opened}}

    def answer_at(self, origin: dict, text: str) -> None:
        #-- said as the run's own reply is: to the job's giver (a fresh id: the run may have replied already)
        self.say(Incoming(id=f"{origin['id']}:{secrets.token_urlsafe(8)}", provider=self.provider, place=f"job:{origin['job']}", thread=origin["thread"],
                          text="", sent_at=0, raw={"job": origin["job"], "giver": origin["giver"], "opened": origin["opened"]}), text)

    def task_thread(self, incoming: Incoming) -> dict:
        """Work a run takes on: given by the job's giver. A person outside the platform reviews it in the thread they set
        the job in; the tenant owner or another agent, as if they had asked (the platform reads the job)."""
        giver, opened = incoming.raw["giver"], incoming.raw["opened"]
        if giver.get("provider"):
            return dict(opened.get("thread") or {})
        return {"fromJobId": incoming.raw["job"]}

    def giver(self, incoming: Incoming) -> dict:
        giver = incoming.raw["giver"]
        return {"giver": dict(giver)} if giver.get("provider") else {}

    def giving_agent(self, incoming: Incoming) -> str:
        return str(incoming.raw["giver"].get("agentId") or "")

    def where(self, incoming: Incoming) -> str:
        return "a scheduled job"

    def party(self, incoming: Incoming) -> str:
        sender = incoming.sender
        if sender and sender.owner:
            return "the owner"
        if incoming.raw["giver"].get("agentId"):
            return f"{self.agent.work.name_of(incoming.account)} <{sender.email if sender and sender.email else incoming.account}>"
        return super().party(incoming)

    def project_hints(self, incoming: Incoming) -> tuple[str | None, dict | None]:
        return None, None


#-- a chat app as the run reads it
CHANNEL_NAMES = {"slack": "Slack", "lark": "Lark", "telegram": "Telegram", "gchat": "Google Chat"}

#-- the threads a task can be given in: the task's field, and the source that says things there
THREAD_FIELDS = (("slackThread", "slack"), ("larkThread", "lark"), ("telegramThread", "telegram"), ("googleChatThread", "gchat"))


def sources_for(agent: Agent) -> dict[str, Source]:
    """The registry: a new channel is one Source subclass and one line here."""
    return {source.provider: source for source in (InternalSource(agent), TeamSource(agent), SlackSource(agent), LarkSource(agent), TelegramSource(agent),
                                                    GoogleChatSource(agent), JobSource(agent))}


def task_reference(task: dict) -> list[str]:
    """The threads a task is linked to, as `reply_to` names them: the task itself, and the thread it came from."""
    out = [f"task:{task['id']}"] if task.get("id") else []
    if (where := task.get("slackThread")) and where.get("channel"):
        out.append(f"slack:{where['channel']}:{where.get('threadTs')}")
    if (where := task.get("larkThread")) and where.get("chatId"):
        out.append(f"lark:{where['chatId']}:{where.get('rootId')}")
    if (where := task.get("telegramThread")) and where.get("chatId"):
        chat = str(where["chatId"])
        out.append(f"tg:{chat}:t{where['topicId']}" if where.get("topicId") else f"tg:{chat}" if not chat.startswith("-") else f"tg:{chat}:{where.get('rootId')}")
    if (where := task.get("googleChatThread")) and where.get("space"):
        space, thread = str(where["space"]).rsplit("/", 1)[-1], str(where.get("thread") or "").rsplit("/", 1)[-1]
        out.append(f"gc:{space}:{thread}" if thread else f"gc:{space}")
    return out

