"""Slack's Web API as the agent's own app (design/chat-socket-plan.md §2): each agent is its own Slack app with a bot,
set up by the tenant owner. Messages reach it over Socket Mode (slack_bot.py); it writes and reads with its bot token here.
"""

from __future__ import annotations

import json
import re
import time
import urllib.error
import urllib.parse
import urllib.request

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
        #-- missing_scope says which one (added to the agent's app, which is installed again)
        needed = f" (the app needs the bot scope {body['needed']})" if body.get("needed") else ""
        raise SlackError(f"{method}: {body.get('error') or 'failed'}{needed}")
    return body


def whoami(bot_token: str) -> dict:
    """The bot a token belongs to: its member id (how a mention of it reads), its name, and its workspace (id and name)."""
    answer = call("auth.test", bot_token)
    return {"user": str(answer.get("user_id") or ""), "name": str(answer.get("user") or ""), "team": str(answer.get("team_id") or ""),
            "teamName": str(answer.get("team") or ""), "bot": str(answer.get("bot_id") or "")}


def user_email(token: str, user: str) -> str:
    """The email Slack itself shows for a member (users:read.email): verified by Slack, so it binds the account
    (identity.resolve). "" when Slack shows none (a bot, a hidden email, a missing scope)."""
    try:
        profile = (call("users.info", token, {"user": user}).get("user") or {})
    except SlackError:
        return ""
    if profile.get("is_bot") or profile.get("deleted"):
        return ""
    return str((profile.get("profile") or {}).get("email") or "").strip().lower()


#-- a member's profile time zone, read again after this long (each turn reads it)
ZONE_TTL_S = 3600
_zones: dict[tuple[str, str], tuple[str, float]] = {}


def user_zone(token: str, user: str) -> str:
    """The IANA time zone on a member's Slack profile (Slack sets it from their device unless they chose one); "" when
    there is none."""
    kept = _zones.get((token, user))
    if kept and time.time() - kept[1] < ZONE_TTL_S:
        return kept[0]
    try:
        profile = (call("users.info", token, {"user": user}).get("user") or {})
    except SlackError:
        return ""
    zone = "" if profile.get("is_bot") or profile.get("deleted") else str(profile.get("tz") or "")
    _zones[(token, user)] = (zone, time.time())
    return zone


def post(token: str, channel: str, thread_ts: str | None, text: str, broadcast: bool = False) -> str:
    """A message from the agent's bot (in the thread when thread_ts is given); its ts."""
    params = {"channel": channel, "thread_ts": thread_ts or None, "text": text[:39000], "reply_broadcast": "true" if broadcast and thread_ts else None}
    return str(call("chat.postMessage", token, params, timeout=20)["ts"])


def upload_files(token: str, channel: str, thread_ts: str | None, files: list) -> None:
    """Files (uploads.SentFile: images and documents) as one message from the agent's bot, in the thread when thread_ts is given: Slack's upload
    (files.getUploadURLExternal, the bytes to its URL, files.completeUploadExternal). The app's files:write scope."""
    uploaded = []
    for file in files:
        slot = call("files.getUploadURLExternal", token, {"filename": file.name, "length": len(file.data)})
        request = urllib.request.Request(str(slot["upload_url"]), data=file.data, method="POST", headers={"content-type": "application/octet-stream"})
        try:
            with urllib.request.urlopen(request, timeout=60) as response:
                response.read()
        except (urllib.error.URLError, TimeoutError, OSError) as error:
            raise SlackError(f"upload of {file.name}: {error}") from error
        uploaded.append({"id": str(slot["file_id"]), "title": file.name})
    if uploaded:
        call("files.completeUploadExternal", token, {"files": json.dumps(uploaded), "channel_id": channel, "thread_ts": thread_ts or None}, timeout=30)


def download(token: str, url: str, limit: int) -> bytes:
    """A file shared with the bot (its url_private_download, the app's files:read scope). Without access Slack answers
    with its sign-in page instead of the file. The bot token goes to Slack's file host only."""
    if urllib.parse.urlsplit(url).hostname != "files.slack.com" or not url.startswith("https://"):
        raise SlackError("file: not on Slack's file host")
    request = urllib.request.Request(url, headers={"authorization": f"Bearer {token}"})
    try:
        with urllib.request.urlopen(request, timeout=60) as response:
            if "text/html" in str(response.headers.get("content-type") or ""):
                raise SlackError("file: no access (the app needs the bot scope files:read)")
            data = response.read(limit + 1)
    except (urllib.error.URLError, TimeoutError, OSError) as error:
        raise SlackError(f"file: {type(error).__name__}") from None
    if len(data) > limit:
        raise SlackError("file: too large")
    return data


def is_target(target: str) -> bool:
    """A channel, direct message or member id (C…, G…, D…, U…, W…), or a channel's name (#general): what Slack can write
    to. Not a platform id, an email or a person's name."""
    target = target.strip()
    return bool(re.fullmatch(r"[CGDUW][A-Z0-9]+", target) or re.fullmatch(r"#?[a-z0-9][a-z0-9._-]{0,79}", target)) and not re.fullmatch(r"[0-9a-f]{24}", target)


def conversation(token: str, target: str) -> str:
    """The conversation to write in: a channel's id or name as given, a person's direct messages by their member id."""
    target = target.strip()
    if re.fullmatch(r"[UW][A-Z0-9]+", target):
        return str(call("conversations.open", token, {"users": target})["channel"]["id"])
    return target


def permalink(token: str, channel: str, ts: str) -> str:
    try:
        return str(call("chat.getPermalink", token, {"channel": channel, "message_ts": ts}).get("permalink") or "")
    except SlackError:
        return ""


def react(token: str, channel: str, ts: str, emoji: str) -> None:
    try:
        call("reactions.add", token, {"channel": channel, "timestamp": ts, "name": emoji.strip().strip(":")})
    except SlackError as error:
        if "already_reacted" not in str(error):
            raise


def history(token: str, channel: str, oldest: str = "", limit: int = 30) -> list[dict]:
    """A conversation's latest messages (newest first, as Slack gives them), from `oldest` (a ts) on."""
    return list(call("conversations.history", token, {"channel": channel, "oldest": oldest or None, "limit": limit}).get("messages") or [])


def replies(token: str, channel: str, thread_ts: str, oldest: str = "", limit: int = 50) -> list[dict]:
    """A thread's messages, its first one included, oldest first."""
    return list(call("conversations.replies", token, {"channel": channel, "ts": thread_ts, "oldest": oldest or None, "limit": limit}).get("messages") or [])


def direct_chats(token: str, limit: int = 50) -> list[tuple[str, str]]:
    """The bot's direct conversations: (id, "im" with one person or "mpim" with several)."""
    found = call("conversations.list", token, {"types": "im,mpim", "limit": limit, "exclude_archived": "true"}).get("channels") or []
    return [(str(item["id"]), "im" if item.get("is_im") else "mpim") for item in found if item.get("id")]
