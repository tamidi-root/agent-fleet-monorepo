"""Slack (design/connectors-plan.md §6.3): the agent's own Slack account, through the company's Slack app's user token.

The app has no bot: every agent is a member of the workspace with its own account. The machine's fleet-host watches
the conversations its agents are in (fleet-host chat/watch.ts) and hands each message for this agent to it over the key
socket; the agent answers from its own account here.
"""

from __future__ import annotations

import json
import re
import urllib.error
import urllib.parse
import urllib.request
import uuid

API = "https://slack.com/api"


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


def whoami(user_token: str) -> tuple[str, str]:
    """The member id of the account a user token belongs to, and its workspace (team id)."""
    answer = call("auth.test", user_token)
    return str(answer["user_id"]), str(answer.get("team_id") or "")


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
