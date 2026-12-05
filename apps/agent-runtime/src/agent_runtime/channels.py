"""The agent's own chat apps (design/chat-socket-plan.md §9.3, §10.4): its Slack and Lark apps, set up by the tenant
owner on its page, each for all its projects or some of them.

The runtime fetches them when the config's `channelsVersion` changes, opens each one's credentials through the key
socket (sealed for the tenant key and this agent), runs one listener per app (slack_bot.py, lark_bot.py) that saves what
it receives in the local chat queue, and reports each app's connection (never a credential) to the platform. Whatever
is said through an app, in or out, is about that app's projects only (§4): the tools here refuse to write about a project
an app doesn't cover.
"""

from __future__ import annotations

import os
import threading
import time
from collections.abc import Callable
from dataclasses import dataclass, field
from typing import Any

from . import lark, slack
from .chat_queue import ChatQueue
from .memory import ANY_PROJECT, GENERAL

SLACK, LARK = "SLACK", "LARK"
ALL_PROJECTS = "ALL_PROJECTS"
#-- an app whose credentials this agent's key can't open yet (key sync adds it): looked at again this often
PENDING_RETRY_S = 60


def channel_context(tenant_id: str, agent_id: str, ref: str) -> str:
    return f"{tenant_id}/agent/{agent_id}/channel/{ref}"


@dataclass
class Channel:
    id: str
    ref: str
    provider: str  # "slack" or "lark"
    scope: str
    project_ids: list[str]
    secret: dict
    nonce: str
    handle: str = ""
    workspace: str = ""
    status: str = ""
    error: str | None = None
    listener: Any = None
    lark_token: tuple[str, float] = ("", 0.0)

    def projects(self, mine: list[str]) -> list[str]:
        """The projects its messages may be about: all the agent's projects, or those chosen that the agent is still on."""
        return list(mine) if self.scope == ALL_PROJECTS else [project for project in self.project_ids if project in mine]

    @property
    def label(self) -> str:
        return " ".join(filter(None, [self.provider.capitalize(), self.workspace and f"({self.workspace})"]))


@dataclass
class Channels:
    state_dir: str
    log: Callable[[str], None]
    items: dict[str, Channel] = field(default_factory=dict)
    version: str | None = None
    synced_at: float = 0.0
    pending: bool = False
    platform: Any = None
    #-- set by a listener when it saved a message: the loop looks at the queue at once
    arrived: threading.Event = field(default_factory=threading.Event)
    queue: ChatQueue | None = None
    #-- the listeners (tests replace them)
    listeners: dict[str, Callable[..., Any]] = field(default_factory=dict)

    def __post_init__(self) -> None:
        if self.queue is None:
            os.makedirs(self.state_dir, exist_ok=True)
            self.queue = ChatQueue(os.path.join(self.state_dir, "chat-queue.db"))
        if not self.listeners:
            from .lark_bot import LarkListener
            from .slack_bot import SlackListener

            self.listeners = {
                "slack": lambda channel, report: SlackListener(channel.ref, str(channel.secret.get("botToken") or ""), str(channel.secret.get("appToken") or ""),
                                                               self.queue, report, self.arrived, self.log),
                "lark": lambda channel, report: LarkListener(channel.ref, channel.secret, self.queue, report, self.arrived, self.log),
            }

    # -- what the platform says ------------------------------------------------------------------------------------

    def sync(self, platform: Any, open_json: Callable[[dict, str], Any], tenant_id: str, agent_id: str, version: str | None) -> None:
        """The apps as the platform lists them now: a new or changed one (new credentials) gets its listener, a removed one's
        stops. Fetched when the version changes, and again shortly while an app's credentials aren't readable yet."""
        self.platform = platform
        if version == self.version and not (self.pending and time.time() - self.synced_at > PENDING_RETRY_S):
            return
        listed = platform.call("GET", "/agent-runtime/channels").get("channels") or []
        pending = False
        seen: set[str] = set()
        for card in listed:
            ref, provider = str(card["ref"]), {SLACK: "slack", LARK: "lark"}.get(str(card.get("provider")))
            if not provider:
                continue
            seen.add(ref)
            nonce = str((card.get("secret") or {}).get("nonce") or "")
            current = self.items.get(ref)
            if current and current.nonce == nonce:
                current.scope, current.project_ids = str(card.get("scope") or ALL_PROJECTS), list(card.get("projectIds") or [])
                continue
            try:
                secret = open_json(card["secret"], channel_context(tenant_id, agent_id, ref)) or {}
            except Exception as error:  # noqa: BLE001 - not readable for this agent yet (key sync widens it): tried again soon
                self.log(f"chat app {ref[:8]} isn't readable for this agent yet ({error})")
                pending = True
                continue
            if current:
                self.stop_one(current)
            channel = Channel(id=str(card["id"]), ref=ref, provider=provider, scope=str(card.get("scope") or ALL_PROJECTS), project_ids=list(card.get("projectIds") or []),
                              secret=secret if isinstance(secret, dict) else {}, nonce=nonce, handle=str(card.get("handle") or ""), workspace=str(card.get("workspace") or ""),
                              status=str(card.get("status") or ""))
            self.items[ref] = channel
            self.start_one(channel)
        for ref in [ref for ref in self.items if ref not in seen]:
            self.stop_one(self.items.pop(ref))
        self.version, self.synced_at, self.pending = version, time.time(), pending
        if self.items:
            self.log("chat apps: " + ", ".join(f"{item.label} {item.ref[:8]}" for item in self.items.values()))

    def start_one(self, channel: Channel) -> None:
        make = self.listeners.get(channel.provider)
        if not make:
            return
        channel.listener = make(channel, lambda status, error=None, handle="", workspace="": self.report(channel, status, error, handle, workspace))
        channel.listener.start()

    def stop_one(self, channel: Channel) -> None:
        if channel.listener:
            channel.listener.stop()
            channel.listener = None

    def stop(self) -> None:
        for channel in self.items.values():
            self.stop_one(channel)

    def report(self, channel: Channel, status: str, error: str | None = None, handle: str = "", workspace: str = "") -> None:
        """How the connection is, when it changes (never a credential)."""
        changed = (status, error) != (channel.status, channel.error) or (handle and handle != channel.handle) or (workspace and workspace != channel.workspace)
        channel.status, channel.error = status, error
        channel.handle, channel.workspace = handle or channel.handle, workspace or channel.workspace
        if not changed or not self.platform:
            return
        body = {"status": status, **({"error": error[:64]} if error else {}), **({"handle": handle[:128]} if handle else {}), **({"workspace": workspace[:128]} if workspace else {})}
        try:
            self.platform.call("PUT", f"/agent-runtime/channels/{channel.id}", body)
        except Exception as failure:  # noqa: BLE001 - visibility only
            self.log(f"chat app {channel.ref[:8]}: status not reported ({failure})")

    # -- finding an app and its credentials ------------------------------------------------------------------------

    def get(self, ref: str | None) -> Channel | None:
        return self.items.get(ref or "")

    def of(self, provider: str) -> list[Channel]:
        return [item for item in self.items.values() if item.provider == provider]

    def slack_token(self, ref: str | None) -> str:
        channel = self.get(ref)
        if not channel or channel.provider != "slack" or not channel.secret.get("botToken"):
            raise ValueError("that Slack app isn't set up for this agent: can't answer there")
        return str(channel.secret["botToken"])

    def lark_client(self, ref: str | None) -> tuple[str, str]:
        """The Lark app's domain and a fresh tenant token."""
        channel = self.get(ref)
        if not channel or channel.provider != "lark" or not channel.secret.get("appId"):
            raise ValueError("that Lark app isn't set up for this agent: can't answer there")
        domain = str(channel.secret.get("domain") or "").rstrip("/")
        token, until = channel.lark_token
        if not token or until - time.time() < lark.TOKEN_MARGIN_S:
            channel.lark_token = lark.tenant_token(domain, str(channel.secret["appId"]), str(channel.secret.get("appSecret") or ""))
        return domain, channel.lark_token[0]

    def covers(self, ref: str | None, project: str | None, mine: list[str]) -> bool:
        """Whether something about `project` may be said through this app: one of its projects; nothing is about a project
        when `project` is GENERAL or ANY_PROJECT (the secretary)."""
        channel = self.get(ref)
        if not channel:
            return False
        if project is ANY_PROJECT or project == GENERAL:
            return True
        return project in channel.projects(mine)

    # -- tools: writing and reading as the agent's bot -------------------------------------------------------------

    def pick(self, provider: str, wanted: str, project: str | None, current: str | None, mine: list[str]) -> Channel | str:
        """The app a tool writes through: the one named (its workspace, bot name or ref), else the conversation's own,
        else the only one that covers the work's project. A text when none may be used."""
        apps = self.of(provider)
        if not apps:
            return f"You have no {provider.capitalize()} app: the tenant owner sets one up on your page."
        wanted = wanted.strip().lower()
        if wanted:
            apps = [item for item in apps if wanted in (item.ref.lower(), item.workspace.lower(), item.handle.lower())]
        elif current and (own := self.get(current)) and own.provider == provider:
            apps = [own]
        usable = [item for item in apps if self.covers(item.ref, project, mine)]
        if not usable:
            return (f"Refused: none of your {provider.capitalize()} apps covers this work's project, and what is said through an app is about its "
                    "projects only. Use the console or the internal channel instead.")
        if len(usable) > 1:
            return f"You have several {provider.capitalize()} apps: say which with `app` ({', '.join(item.workspace or item.ref for item in usable)})."
        return usable[0]

    def helpers(self, project: str | None, mine: list[str], current: str | None = None) -> list:
        """slack_post, slack_react and slack_read; lark_post and lark_read: for the agent's apps, as its bot. `project`: the
        work's project (an app that doesn't cover it is refused); `current`: the app the conversation came through."""
        from .inner import Helper

        out: list = []
        app = {"app": (str, "Which of your apps, when you have several (its workspace)")}
        if self.of("slack"):
            def slack_app(args: dict) -> Channel | str:
                return self.pick("slack", str(args.get("app") or ""), project, current, mine)

            def post(args: dict) -> str:
                found = slack_app(args)
                if isinstance(found, str):
                    return found
                text = str(args.get("text") or "").strip()
                if not text:
                    return "Write the message."
                token = str(found.secret["botToken"])
                try:
                    channel = slack.conversation(token, str(args["channel"]))
                    thread = str(args.get("thread_ts") or "").strip() or None
                    ts = slack.post(token, channel, thread, text, bool(args.get("also_to_channel")))
                except slack.SlackError as error:
                    return f"Not posted: {error}. A missing scope or a channel the bot isn't in is the tenant owner's to fix (add the bot to the channel)."
                self.queue.join(found.ref, f"{channel}:{thread or ts}")
                link = slack.permalink(token, channel, ts)
                return f"Posted (ts {ts})" + (f": {link}" if link else ".")

            def react(args: dict) -> str:
                found = slack_app(args)
                if isinstance(found, str):
                    return found
                token = str(found.secret["botToken"])
                try:
                    slack.react(token, slack.conversation(token, str(args.get("channel") or "")), str(args.get("ts") or ""), str(args.get("emoji") or ""))
                except slack.SlackError as error:
                    return f"Not reacted: {error}."
                return "Reacted."

            def read(args: dict) -> str:
                found = slack_app(args)
                if isinstance(found, str):
                    return found
                token = str(found.secret["botToken"])
                limit = max(1, min(int(args.get("limit") or 20), 50))
                try:
                    channel = slack.conversation(token, str(args["channel"]))
                    thread = str(args.get("thread_ts") or "").strip()
                    messages = slack.replies(token, channel, thread, limit=limit) if thread else list(reversed(slack.history(token, channel, limit=limit)))
                except slack.SlackError as error:
                    return f"Not read: {error}. The bot reads only where it was added."
                lines = [f"- {item.get('ts')} {item.get('user') or item.get('bot_id') or '?'}: {str(item.get('text') or '')[:600]}" for item in messages]
                return "\n".join(lines) or "Nothing there."

            out += [
                Helper("slack_post", "Write in Slack as your bot: a channel the bot was added to (its id), a person's direct messages (their member id U…), "
                       "or a thread (thread_ts). Slack only: a Lark chat is written with lark_post.",
                       {"channel": (str, "A channel id (C…), or a member id (U…) for their direct messages"), "text": (str, "The message (Slack mrkdwn)")}, post,
                       {"thread_ts": (str, "Reply in this thread"), "also_to_channel": (bool, "A thread reply also shown in the channel"), **app}),
                Helper("slack_react", "React to a Slack message with an emoji, as your bot.",
                       {"channel": (str, "The channel id"), "ts": (str, "The message's ts"), "emoji": (str, "The emoji's name, e.g. eyes")}, react, app),
                Helper("slack_read", "Read a Slack channel's latest messages, or a thread, where your bot was added.",
                       {"channel": (str, "The channel id, or a member id for your direct messages with them")}, read,
                       {"thread_ts": (str, "Read this thread"), "limit": (int, "How many messages (default 20, at most 50)"), **app}),
            ]
        if self.of("lark"):
            def lark_app(args: dict) -> Channel | str:
                return self.pick("lark", str(args.get("app") or ""), project, current, mine)

            def lark_post(args: dict) -> str:
                found = lark_app(args)
                if isinstance(found, str):
                    return found
                text = str(args.get("text") or "").strip()
                if not text:
                    return "Write the message."
                try:
                    domain, token = self.lark_client(found.ref)
                    if args.get("reply_to"):
                        sent = lark.reply(domain, token, str(args["reply_to"]), text, bool(args.get("in_thread")))
                    else:
                        chat = lark.find_chat(domain, token, str(args.get("chat") or ""))
                        sent = lark.send(domain, token, chat, text)
                except (lark.LarkError, ValueError) as error:
                    return f"Not sent: {error}. A chat the bot isn't in is the tenant owner's to fix (add the bot to it)."
                return f"Sent (message {sent})."

            def lark_read(args: dict) -> str:
                found = lark_app(args)
                if isinstance(found, str):
                    return found
                try:
                    domain, token = self.lark_client(found.ref)
                    chat = lark.find_chat(domain, token, str(args.get("chat") or ""))
                    days = max(0.1, min(float(args.get("days") or 1), 7))
                    messages = lark.messages_since(domain, token, chat, int(time.time() - days * 86400), max(1, min(int(args.get("limit") or 20), 50)))
                except (lark.LarkError, ValueError) as error:
                    return f"Not read: {error}. The bot reads only chats it was added to."
                from .lark_bot import message_text

                lines = []
                for item in messages:
                    text, files = message_text(str(item.get("msg_type") or ""), str((item.get("body") or {}).get("content") or ""), [
                        {"key": m.get("key"), "name": m.get("name")} for m in item.get("mentions") or []])
                    lines.append(f"- {item.get('message_id')} {(item.get('sender') or {}).get('id') or '?'}: {(text or ', '.join(files))[:600]}")
                return "\n".join(lines) or "Nothing there."

            out += [
                Helper("lark_post", "Write in Lark as your bot: a new message in a chat the bot is in (by its id oc_… or name), or a reply to a message. "
                       "Lark is not Slack: a Lark group is never a Slack channel.",
                       {"text": (str, "The message (plain text)")}, lark_post,
                       {"chat": (str, "The chat's id or name"), "reply_to": (str, "Reply to this message id (om_…)"), "in_thread": (bool, "Reply in the message's thread"), **app}),
                Helper("lark_read", "Read a Lark chat's latest messages, where your bot was added (each read costs one of Lark's monthly calls).",
                       {"chat": (str, "The chat's id or name")}, lark_read, {"days": (float, "How far back (default 1)"), "limit": (int, "How many (default 20)"), **app}),
            ]
        return out
