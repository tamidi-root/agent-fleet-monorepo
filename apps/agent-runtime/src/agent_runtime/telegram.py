"""Telegram: the Bot API as the agent's own bot (design/chat-socket-plan.md §11).

Each agent is its own bot, made in BotFather by the tenant owner; its token is all there is (no app, no scopes, no
workspace). Messages reach it by long polling (`getUpdates`, telegram_bot.py); it writes with `sendMessage`. Telegram
shows no email: who a person is comes from the tenant owner or the chain (identity.py), never from Telegram.
"""

from __future__ import annotations

from collections.abc import Callable

import json
import time
import urllib.error
import urllib.parse
import urllib.request

API = "https://api.telegram.org"
#-- a message longer than this is sent in parts
MAX_TEXT = 4096
#-- the Bot API gives files up to this size
MAX_FILE = 20 * 1024 * 1024
#-- a call that couldn't reach Telegram (no connection made, so nothing was sent) is tried again after these pauses
RETRY_PAUSES_S = (1.0, 3.0)


class TelegramError(Exception):
    def __init__(self, message: str, code: int = 0, unreached: bool = False) -> None:
        super().__init__(message)
        self.code = code
        #-- Telegram wasn't reached (DNS, connect, TLS): the request never arrived, so trying again sends nothing twice
        self.unreached = unreached


def _retried(send: Callable[[], dict | list | bool]) -> dict | list | bool:
    """A call tried again, after a short pause, while Telegram can't be reached (it was, now and then, from a computer
    whose network is fine): only then, as a request that arrived might have been carried out."""
    for wait in RETRY_PAUSES_S:
        try:
            return send()
        except TelegramError as error:
            if not error.unreached:
                raise
            time.sleep(wait)
    return send()


def call(token: str, method: str, body: dict | None = None, timeout: float = 20) -> dict | list | bool:
    """One Bot API call; Telegram's own error (error_code and description) as TelegramError. The token never appears in
    an error."""
    request = urllib.request.Request(f"{API}/bot{token}/{method}", data=json.dumps(body or {}).encode(), method="POST",
                                     headers={"content-type": "application/json; charset=utf-8"})
    return _retried(lambda: _answer(request, method, timeout))


def call_form(token: str, method: str, fields: dict[str, str], files: list, timeout: float = 60) -> dict | list | bool:
    """A Bot API call with files (uploads.SentFile) as multipart/form-data: photos and documents."""
    from .uploads import multipart

    data, kind = multipart(fields, files)
    request = urllib.request.Request(f"{API}/bot{token}/{method}", data=data, method="POST", headers={"content-type": kind})
    return _retried(lambda: _answer(request, method, timeout))


def _answer(request: urllib.request.Request, method: str, timeout: float) -> dict | list | bool:
    try:
        with urllib.request.urlopen(request, timeout=timeout) as response:
            answer = json.loads(response.read() or b"{}")
    except urllib.error.HTTPError as error:
        try:
            answer = json.loads(error.read() or b"{}")
        except ValueError:
            raise TelegramError(f"{method}: HTTP {error.code}", error.code) from None
    except urllib.error.URLError as error:
        #-- urlopen wraps what failed before the request was sent (DNS, connect, TLS) in URLError; a timeout or a dropped
        #-- connection once sent isn't wrapped, and may have been carried out
        raise TelegramError(f"{method}: URLError", unreached=not isinstance(error.reason, TimeoutError)) from None
    except (TimeoutError, ValueError, OSError) as error:
        raise TelegramError(f"{method}: {type(error).__name__}") from None
    if not answer.get("ok"):
        raise TelegramError(f"{method}: {answer.get('error_code')} {answer.get('description') or 'refused'}".strip(), int(answer.get("error_code") or 0))
    return answer.get("result")


def me(token: str) -> dict:
    """The bot: its id and @username."""
    found = call(token, "getMe")
    return found if isinstance(found, dict) else {}


def delete_webhook(token: str) -> None:
    """A webhook set elsewhere would keep getUpdates from working: removed, the updates kept."""
    call(token, "deleteWebhook", {"drop_pending_updates": False})


def updates(token: str, offset: int, timeout: int = 50) -> list[dict]:
    """New updates from `offset`, waiting up to `timeout` seconds for one (Telegram answers the moment one comes)."""
    found = call(token, "getUpdates", {"offset": offset, "timeout": timeout, "allowed_updates": ["message", "my_chat_member"]}, timeout=timeout + 15)
    return [item for item in found if isinstance(item, dict)] if isinstance(found, list) else []


def parts(text: str, size: int = MAX_TEXT) -> list[str]:
    """The text in parts Telegram takes, cut at a line break when there is one."""
    out, rest = [], text
    while len(rest) > size:
        cut = rest.rfind("\n", 0, size)
        cut = cut if cut > size // 2 else size
        out.append(rest[:cut])
        rest = rest[cut:].lstrip("\n")
    return [*out, rest] if rest else out


def send(token: str, chat: str, text: str, reply_to: str | None = None, topic: str | None = None) -> str:
    """Plain text in a chat, as the bot: a reply to a message when `reply_to` (it stays in its thread), in a forum topic
    when `topic`. The id of the last message sent."""
    sent = ""
    for index, part in enumerate(parts(text) or [""]):
        body: dict = {"chat_id": chat, "text": part}
        if topic:
            body["message_thread_id"] = int(topic)
        if reply_to and index == 0:
            body["reply_parameters"] = {"message_id": int(reply_to), "allow_sending_without_reply": True}
        found = call(token, "sendMessage", body)
        sent = str((found or {}).get("message_id") or "") if isinstance(found, dict) else sent
    return sent


def send_photos(token: str, chat: str, images: list, reply_to: str | None = None, topic: str | None = None) -> list[str]:
    """Images (uploads.SentFile, up to 10) as the bot: one photo (sendPhoto), or an album (sendMediaGroup); a reply to a
    message when `reply_to`, in a forum topic when `topic`. The ids of the messages sent."""
    if not images:
        return []
    fields: dict[str, str] = {"chat_id": str(chat)}
    if topic:
        fields["message_thread_id"] = str(int(topic))
    if reply_to:
        fields["reply_parameters"] = json.dumps({"message_id": int(reply_to), "allow_sending_without_reply": True})
    if len(images) == 1:
        found = call_form(token, "sendPhoto", fields, [("photo", images[0])])
        return [str(found.get("message_id"))] if isinstance(found, dict) and found.get("message_id") else []
    media = [{"type": "photo", "media": f"attach://photo{index}"} for index in range(len(images))]
    found = call_form(token, "sendMediaGroup", {**fields, "media": json.dumps(media)}, [(f"photo{index}", image) for index, image in enumerate(images)])
    return [str(item.get("message_id")) for item in found if isinstance(item, dict) and item.get("message_id")] if isinstance(found, list) else []


def send_documents(token: str, chat: str, files: list, reply_to: str | None = None, topic: str | None = None) -> list[str]:
    """Documents (uploads.SentFile: text, PDF, Word, Excel) as the bot, one message each (sendDocument); a reply to a
    message when `reply_to`, in a forum topic when `topic`. The ids of the messages sent."""
    fields: dict[str, str] = {"chat_id": str(chat)}
    if topic:
        fields["message_thread_id"] = str(int(topic))
    if reply_to:
        fields["reply_parameters"] = json.dumps({"message_id": int(reply_to), "allow_sending_without_reply": True})
    sent = []
    for file in files:
        found = call_form(token, "sendDocument", fields, [("document", file)])
        if isinstance(found, dict) and found.get("message_id"):
            sent.append(str(found["message_id"]))
    return sent


def send_files(token: str, chat: str, files: list, reply_to: str | None = None, topic: str | None = None) -> list[str]:
    """Files (uploads.SentFile): the images as photos (an album), then the others as documents. The ids of the messages sent."""
    return (send_photos(token, chat, [file for file in files if file.image], reply_to, topic)
            + send_documents(token, chat, [file for file in files if not file.image], reply_to, topic))


def react(token: str, chat: str, message: str, emoji: str) -> None:
    call(token, "setMessageReaction", {"chat_id": chat, "message_id": int(message), "reaction": [{"type": "emoji", "emoji": emoji}]})


def leave(token: str, chat: str) -> None:
    call(token, "leaveChat", {"chat_id": chat})


def download(token: str, file_id: str) -> bytes:
    """A file sent to the bot (Telegram gives up to 20 MB)."""
    found = call(token, "getFile", {"file_id": file_id})
    path = str((found or {}).get("file_path") or "") if isinstance(found, dict) else ""
    if not path:
        raise TelegramError("getFile: no path")
    if int((found or {}).get("file_size") or 0) > MAX_FILE:
        raise TelegramError("getFile: too large")
    try:
        with urllib.request.urlopen(f"{API}/file/bot{token}/{urllib.parse.quote(path)}", timeout=60) as response:
            return response.read(MAX_FILE + 1)[:MAX_FILE]
    except (urllib.error.URLError, TimeoutError, OSError) as error:
        raise TelegramError(f"file: {type(error).__name__}") from None
