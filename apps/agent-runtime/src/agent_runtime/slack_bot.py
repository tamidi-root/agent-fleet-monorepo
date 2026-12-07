"""The agent's Slack app, listened to over Socket Mode (design/chat-socket-plan.md §4, §10.4).

One listener per app, on its own thread: `apps.connections.open` with the app-level token gives a websocket URL; each
event that comes is checked against the delivery rule, saved in the agent's chat queue, and only then acknowledged.
Slack asks for a new connection every few hours (`disconnect`), and a connection whose pings go unanswered is closed by
the websocket's keepalive: either way it connects again, backing off. After (re)connecting, one catch-up reads what
was said while no connection was open: the bot's direct chats and the threads it is in.
"""

from __future__ import annotations

import json
import re
import threading
import time
from collections.abc import Callable

from . import slack
from .chat_queue import ChatQueue

#-- what the delivery rule reads in a message: mentions as Slack writes them
MENTION = re.compile(r"<@([UW][A-Z0-9]+)(?:\|[^>]*)?>")
#-- message subtypes that are a person writing (the rest: edits, joins, bots, ...)
PERSON_SUBTYPES = (None, "", "file_share", "thread_broadcast")
#-- back-off between connections, and how far back a catch-up reads
BACKOFF_S = (2, 5, 15, 30, 60, 120, 300)
CATCH_UP_S = 86400
#-- errors no reconnect fixes: the owner has to change the app or its tokens
FATAL = ("invalid_auth", "not_authed", "token_revoked", "account_inactive", "missing_scope", "not_allowed_token_type", "invalid_app_token")


def slack_item(event: dict, ref: str, me: str, queue: ChatQueue | None, channel_type: str = "") -> dict | None:
    """A message event as the agent's chat item, or None when the delivery rule leaves it: a direct message to the bot, a
    mention of it, or a reply in a thread it is in. Bots (other agents' included) and the agent's own messages are left."""
    if event.get("type") not in ("message", "app_mention") or event.get("subtype") not in PERSON_SUBTYPES:
        return None
    if event.get("bot_id") or event.get("bot_profile") or not event.get("user") or event.get("user") == me:
        return None
    channel, ts = str(event.get("channel") or ""), str(event.get("ts") or "")
    if not channel or not ts:
        return None
    kind = str(event.get("channel_type") or channel_type or ("im" if channel.startswith("D") else "channel"))
    thread_ts = str(event.get("thread_ts") or "")
    text = str(event.get("text") or "")
    mentions = list(dict.fromkeys(MENTION.findall(text)))
    mentioned = event.get("type") == "app_mention" or (me and me in mentions)
    in_thread = bool(thread_ts) and thread_ts != ts and queue is not None and queue.in_thread(ref, f"{channel}:{thread_ts}")
    if not (kind == "im" or mentioned or in_thread):
        return None
    if mentioned and me and me not in mentions:
        mentions.append(me)
    return {
        "provider": "slack", "connector": ref, "at": int(float(ts) * 1000), "account": me, "mentions": mentions, "text": text,
        "files": [str(file.get("name") or file.get("title") or "file") for file in event.get("files") or []],
        "fileRefs": file_refs(event.get("files") or []),
        "place": {"channel": channel, "channelType": kind, "ts": ts, **({"threadTs": thread_ts} if thread_ts else {}), "user": str(event["user"]), "bot": False},
    }


def file_refs(files: list[dict]) -> list[dict]:
    """How to download the files of a message: the ones Slack holds (not a link to elsewhere, nor one hidden by the plan)."""
    return [{"name": str(file.get("name") or file.get("title") or "file"), "type": str(file.get("mimetype") or ""),
             "size": int(file.get("size") or 0), "url": str(file["url_private_download"])}
            for file in files if isinstance(file, dict) and file.get("url_private_download") and file.get("mode") not in ("external", "tombstone", "hidden_by_limit")]


def keep(queue: ChatQueue, item: dict) -> bool:
    """A delivered message saved (False: seen before); a group message the bot is now part of opens its thread to it."""
    place = item["place"]
    root = place.get("threadTs") or place["ts"]
    if place["channelType"] != "im":
        queue.join(item["connector"], f"{place['channel']}:{root}")
    return queue.save(item["connector"], "slack", f"{place['channel']}:{place['ts']}", item, f"slack:{place['channel']}:{root}", place["user"], item["at"])


def category(error: BaseException) -> str:
    """Slack's own error code, or a general category (never content)."""
    text = str(error)
    for code in FATAL:
        if code in text:
            return code
    return "connection_failed"


class SlackListener:
    """One app's connection, on its own thread, until stopped."""

    def __init__(self, ref: str, bot_token: str, app_token: str, queue: ChatQueue, report: Callable[..., None], arrived: threading.Event,
                 log: Callable[[str], None]) -> None:
        self.ref, self.bot_token, self.app_token = ref, bot_token, app_token
        self.queue, self.report, self.arrived, self.log = queue, report, arrived, log
        self.me = ""
        self.stopped = threading.Event()
        self.thread = threading.Thread(target=self.run, name=f"slack-{ref[:8]}", daemon=True)

    def start(self) -> None:
        self.thread.start()

    def stop(self) -> None:
        self.stopped.set()

    def run(self) -> None:
        failures = 0
        while not self.stopped.is_set():
            try:
                who = slack.whoami(self.bot_token)
                self.me = who["user"]
                self.connect(who)
                failures = 0
            except Exception as error:  # noqa: BLE001 - a connection that fails is tried again, backing off
                failures += 1
                kind = category(error)
                self.log(f"slack app {self.ref[:8]}: {kind} ({str(error)[:200]})")
                self.report("FAILED", kind)
                if kind in FATAL:
                    #-- nothing to try until the owner changes it (new credentials restart the listener)
                    self.stopped.wait(1800)
                    continue
            self.stopped.wait(BACKOFF_S[min(failures, len(BACKOFF_S) - 1)])

    def connect(self, who: dict) -> None:
        from websockets.sync.client import connect

        url = str(slack.call("apps.connections.open", self.app_token)["url"])
        with connect(url, open_timeout=20, ping_interval=30, ping_timeout=30, max_size=2**22) as socket:
            while not self.stopped.is_set():
                try:
                    raw = socket.recv(timeout=5)
                except TimeoutError:
                    continue
                message = json.loads(raw)
                kind = message.get("type")
                if kind == "hello":
                    self.report("CONNECTED", None, who.get("name") or "", who.get("teamName") or "")
                    threading.Thread(target=self.catch_up, name=f"slack-catch-up-{self.ref[:8]}", daemon=True).start()
                elif kind == "disconnect":
                    return
                elif kind == "events_api":
                    event = ((message.get("payload") or {}).get("event")) or {}
                    item = slack_item(event, self.ref, self.me, self.queue)
                    if item and keep(self.queue, item):
                        self.arrived.set()
                if message.get("envelope_id"):
                    #-- acknowledged once saved (an unacknowledged one is sent again)
                    socket.send(json.dumps({"envelope_id": message["envelope_id"]}))

    def catch_up(self) -> None:
        """What was said while no connection was open: the direct chats and the threads the bot is in, since the last
        message saved (at most a day). What was already saved is dropped by its id."""
        last = self.queue.last_at(self.ref)
        if not last:
            return
        since = max(last, int((time.time() - CATCH_UP_S) * 1000))
        oldest = f"{since / 1000:.6f}"
        found = 0
        try:
            for channel, kind in slack.direct_chats(self.bot_token)[:20]:
                for message in slack.history(self.bot_token, channel, oldest):
                    item = slack_item({**message, "channel": channel}, self.ref, self.me, self.queue, kind)
                    found += bool(item and keep(self.queue, item))
            for thread in self.queue.threads(self.ref, since)[:20]:
                channel, root = thread.split(":", 1)
                for message in slack.replies(self.bot_token, channel, root, oldest):
                    item = slack_item({**message, "channel": channel}, self.ref, self.me, self.queue)
                    found += bool(item and keep(self.queue, item))
        except slack.SlackError as error:
            self.log(f"slack app {self.ref[:8]}: catch-up stopped ({error})")
        if found:
            self.log(f"slack app {self.ref[:8]}: {found} message(s) caught up")
            self.arrived.set()
