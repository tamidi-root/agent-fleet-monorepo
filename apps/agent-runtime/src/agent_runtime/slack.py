"""Slack (design/connectors-plan.md §6.3): the company's Slack app, listened to over Socket Mode, and the agent's own
Slack account for answering.

The app has no bot: every agent is a member of the workspace with its own account, and the app's user events are the
messages those accounts can see. One app-level token (the connector's secret) opens the connection; Slack gives each
event to one of the open connections, so every listening agent passes on whatever it gets, and the platform decides
which agents it is for. An event is acknowledged only once the platform has it: one that isn't comes again.
"""

from __future__ import annotations

import json
import re
import threading
import urllib.error
import urllib.parse
import urllib.request
import uuid
from collections.abc import Callable
from typing import Any

API = "https://slack.com/api"
#-- plain messages, and the kinds that still carry what a person said (a file with a comment, a reply sent to the channel)
SAID = {None, "file_share", "thread_broadcast"}
MENTION = re.compile(r"<@([UW][A-Z0-9]+)(?:\|[^>]*)?>")
CHANNEL_TYPES = {"C": "channel", "G": "group", "D": "im"}


class SlackError(Exception):
    pass


def call(method: str, token: str, params: dict | None = None, timeout: float = 10) -> dict:
    """A Web API call (form-encoded, the token in the header); Slack's own error as SlackError."""
    data = urllib.parse.urlencode({key: value for key, value in (params or {}).items() if value is not None}).encode()
    request = urllib.request.Request(f"{API}/{method}", data=data, method="POST", headers={"authorization": f"Bearer {token}", "content-type": "application/x-www-form-urlencoded"})
    try:
        with urllib.request.urlopen(request, timeout=timeout) as response:
            body = json.loads(response.read() or b"{}")
    except (urllib.error.URLError, TimeoutError, ValueError) as error:
        raise SlackError(f"{method}: {error}") from error
    if not body.get("ok"):
        #-- missing_scope says which one (the company's Slack app grants it to the agent's user token)
        needed = f" (needs the user scope {body['needed']})" if body.get("needed") else ""
        raise SlackError(f"{method}: {body.get('error') or 'failed'}{needed}")
    return body


def whoami(user_token: str) -> str:
    """The member id of the account a user token belongs to."""
    return str(call("auth.test", user_token)["user_id"])


def user_email(user_token: str, user: str) -> str:
    """The email Slack itself shows for a member (users:read.email): verified by Slack, so it binds the account
    (identity.resolve). "" when Slack shows none (a bot, a hidden email, a missing scope)."""
    try:
        profile = (call("users.info", user_token, {"user": user}).get("user") or {})
    except SlackError:
        return ""
    if profile.get("is_bot") or profile.get("deleted"):
        return ""
    return str((profile.get("profile") or {}).get("email") or "").strip().lower()


def visible_to(app_token: str, event_context: str) -> list[str]:
    """The app's members who can see an event (the event itself names only one): needs authorizations:read."""
    users: list[str] = []
    cursor = None
    while True:
        page = call("apps.event.authorizations.list", app_token, {"event_context": event_context, "cursor": cursor})
        users += [str(item["user_id"]) for item in page.get("authorizations") or [] if item.get("user_id")]
        cursor = (page.get("response_metadata") or {}).get("next_cursor")
        if not cursor:
            return users


def post(user_token: str, channel: str, thread_ts: str | None, text: str, broadcast: bool = False) -> str:
    """A message from the agent's own account (in the thread when thread_ts is given); its ts. Straight through the Web
    API with the agent's user token, so it reads like the agent's own: Slack's hosted MCP server stamps "Sent using
    <app>" under everything it sends."""
    params = {"channel": channel, "thread_ts": thread_ts or None, "text": text[:39000], "reply_broadcast": "true" if broadcast and thread_ts else None}
    return str(call("chat.postMessage", user_token, params, timeout=20)["ts"])


def conversation(user_token: str, target: str) -> str:
    """The conversation to write in: a channel's id or name as given, a person's direct messages by their member id."""
    target = target.strip()
    if re.fullmatch(r"[UW][A-Z0-9]+", target):
        return str(call("conversations.open", user_token, {"users": target})["channel"]["id"])
    return target


def permalink(user_token: str, channel: str, ts: str) -> str:
    try:
        return str(call("chat.getPermalink", user_token, {"channel": channel, "message_ts": ts}).get("permalink") or "")
    except SlackError:
        return ""


def react(user_token: str, channel: str, ts: str, emoji: str) -> None:
    try:
        call("reactions.add", user_token, {"channel": channel, "timestamp": ts, "name": emoji.strip().strip(":")})
    except SlackError as error:
        if "already_reacted" not in str(error):
            raise


def set_photo(user_token: str, image: bytes, filename: str = "avatar.png") -> None:
    """The account's profile photo (needs users.profile:write): a multipart upload, Slack's own error as SlackError."""
    boundary = f"fleet{uuid.uuid4().hex}"
    body = (f'--{boundary}\r\ncontent-disposition: form-data; name="image"; filename="{filename}"\r\ncontent-type: application/octet-stream\r\n\r\n').encode() + image + f"\r\n--{boundary}--\r\n".encode()
    request = urllib.request.Request(f"{API}/users.setPhoto", data=body, method="POST", headers={"authorization": f"Bearer {user_token}", "content-type": f"multipart/form-data; boundary={boundary}"})
    try:
        with urllib.request.urlopen(request, timeout=30) as response:
            answer = json.loads(response.read() or b"{}")
    except (urllib.error.URLError, TimeoutError, ValueError) as error:
        raise SlackError(f"users.setPhoto: {error}") from error
    if not answer.get("ok"):
        raise SlackError(f"users.setPhoto: {answer.get('error') or 'failed'}")


def mentions(text: str) -> list[str]:
    return list(dict.fromkeys(MENTION.findall(text or "")))


def place_of(event: dict) -> dict | None:
    """Where a message event was said, or None when it isn't something a person said (an edit, a deletion, a join)."""
    if event.get("type") != "message" or event.get("subtype") not in SAID or event.get("hidden") or event.get("bot_id"):
        return None
    channel, user, ts = event.get("channel"), event.get("user"), event.get("ts")
    if not (channel and user and ts):
        return None
    channel_type = event.get("channel_type") or CHANNEL_TYPES.get(str(channel)[:1], "channel")
    return {"channel": str(channel), "channelType": str(channel_type), "ts": str(ts), "user": str(user), **({"threadTs": str(event["thread_ts"])} if event.get("thread_ts") else {})}


class Listener(threading.Thread):
    """Keeps a Socket Mode connection open while the app token is there, and hands each events_api payload to
    `handle` (which raises when the platform didn't take it: no ack, Slack sends it again)."""

    def __init__(self, app_token: Callable[[], str | None], handle: Callable[[dict], None], log: Callable[[str], None]) -> None:
        super().__init__(name="slack-listener", daemon=True)
        self.app_token = app_token
        self.handle = handle
        self.log = log
        self.stopped = threading.Event()

    def run(self) -> None:
        backoff = 5.0
        while not self.stopped.is_set():
            token = self.app_token()
            if not token:
                self.stopped.wait(30)
                continue
            try:
                self.connect(token)
                backoff = 5.0
            except Exception as error:  # noqa: BLE001 - the listener keeps trying; the agent goes on meanwhile
                self.log(f"slack: connection lost ({error}); again in {int(backoff)}s")
                self.stopped.wait(backoff)
                backoff = min(backoff * 2, 300.0)

    def connect(self, token: str) -> None:
        from websockets.sync.client import connect

        url = call("apps.connections.open", token)["url"]
        with connect(url, open_timeout=15, close_timeout=5) as socket:
            for raw in socket:
                if self.stopped.is_set() or token != self.app_token():
                    return
                frame: dict[str, Any] = json.loads(raw)
                kind = frame.get("type")
                if kind == "hello":
                    self.log("slack: listening")
                elif kind == "disconnect":
                    #-- Slack asks for a new connection (a refresh, or it is moving): open one
                    return
                elif kind == "events_api" and frame.get("envelope_id"):
                    try:
                        self.handle(frame.get("payload") or {})
                    except Exception as error:  # noqa: BLE001 - not acknowledged: Slack sends it again
                        self.log(f"slack: event not passed on ({error})")
                        continue
                    socket.send(json.dumps({"envelope_id": frame["envelope_id"]}))
                elif frame.get("envelope_id"):
                    #-- interactivity or slash commands the app doesn't use: acknowledged so they aren't sent again
                    socket.send(json.dumps({"envelope_id": frame["envelope_id"]}))

    def stop(self) -> None:
        self.stopped.set()

