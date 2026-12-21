"""Lark (or Feishu): the Open API as the agent's own app (design/chat-socket-plan.md §2).

Each agent is its own self-built Lark app with a bot, set up by the tenant owner. The runtime signs in as the app (its
tenant access token, from the app id and secret) and writes as the bot; messages reach it over the app's long
connection (lark_bot.py). There is no user sign-in.
"""

from __future__ import annotations

import json
import time
import urllib.error
import urllib.parse
import urllib.request

#-- a tenant token is fetched again when it has less than this left (Lark's last two hours)
TOKEN_MARGIN_S = 600


class LarkError(Exception):
    """Lark's own refusal, or (`transient`) Lark not reached: the network, a timeout, rate limiting (HTTP 429) or a 5xx."""

    def __init__(self, message: str, transient: bool = False) -> None:
        super().__init__(message)
        self.transient = transient


def _transient(error: Exception) -> bool:
    code = getattr(error, "code", None)
    return not isinstance(code, int) or code == 429 or code >= 500


def _post_json(url: str, body: dict, timeout: float = 20) -> dict:
    request = urllib.request.Request(url, data=json.dumps(body).encode(), method="POST", headers={"content-type": "application/json; charset=utf-8"})
    try:
        with urllib.request.urlopen(request, timeout=timeout) as response:
            return json.loads(response.read() or b"{}")
    except urllib.error.HTTPError as error:
        try:
            return json.loads(error.read() or b"{}")
        except ValueError:
            raise LarkError(f"HTTP {error.code}", transient=_transient(error)) from None
    except (urllib.error.URLError, TimeoutError, ValueError) as error:
        raise LarkError(str(error), transient=_transient(error)) from error


def tenant_token(domain: str, app_id: str, app_secret: str) -> tuple[str, float]:
    """The app's tenant access token and when it runs out (a self-built app's: no user involved)."""
    answer = _post_json(f"{domain.rstrip('/')}/open-apis/auth/v3/tenant_access_token/internal", {"app_id": app_id, "app_secret": app_secret})
    if answer.get("code") not in (0, None) or not answer.get("tenant_access_token"):
        raise LarkError(f"tenant token: {answer.get('code')} {answer.get('msg') or 'refused'}".strip())
    return str(answer["tenant_access_token"]), time.time() + float(answer.get("expire") or 7200)


# -- the Lark API with the app's tenant token ---------------------------------------------------------------------------

def api(domain: str, token: str, method: str, path: str, params: dict | None = None, body: dict | None = None, timeout: float = 15,
        raw: tuple[bytes, str] | None = None) -> dict:
    """One Open API call as the agent's app (its tenant token); Lark's own error (code and msg) as LarkError. `raw`: a body
    already encoded, with its content type (an upload)."""
    url = f"{domain.rstrip('/')}{path}" + (f"?{urllib.parse.urlencode({k: v for k, v in params.items() if v is not None})}" if params else "")
    data, kind = raw if raw else (json.dumps(body).encode() if body is not None else None, "application/json; charset=utf-8")
    request = urllib.request.Request(url, data=data, method=method, headers={"authorization": f"Bearer {token}", "content-type": kind})
    try:
        with urllib.request.urlopen(request, timeout=timeout) as response:
            answer = json.loads(response.read() or b"{}")
    except urllib.error.HTTPError as error:
        try:
            answer = json.loads(error.read() or b"{}")
        except ValueError:
            raise LarkError(f"{path}: HTTP {error.code}") from None
    except (urllib.error.URLError, TimeoutError, ValueError) as error:
        raise LarkError(f"{path}: {error}") from error
    if answer.get("code") not in (0, None):
        raise LarkError(f"{path}: {answer.get('code')} {answer.get('msg') or ''}".strip())
    return answer.get("data") or {}


def bot_info(domain: str, token: str) -> dict:
    """The app's bot as Lark shows it: its name (app_name) and its open_id (how a mention of it reads)."""
    request = urllib.request.Request(f"{domain.rstrip('/')}/open-apis/bot/v3/info", headers={"authorization": f"Bearer {token}"})
    try:
        with urllib.request.urlopen(request, timeout=15) as response:
            answer = json.loads(response.read() or b"{}")
    except (urllib.error.URLError, TimeoutError, ValueError) as error:
        raise LarkError(f"bot info: {error}", transient=_transient(error)) from error
    if answer.get("code") not in (0, None):
        raise LarkError(f"bot info: {answer.get('code')} {answer.get('msg') or ''}".strip())
    return answer.get("bot") or {}


def organization(domain: str, token: str) -> str:
    """The organization's name, when the app may read it (tenant:tenant:readonly); "" otherwise."""
    try:
        return str((api(domain, token, "GET", "/open-apis/tenant/v2/tenant/query").get("tenant") or {}).get("name") or "")
    except LarkError:
        return ""


def messages_since(domain: str, token: str, chat_id: str, since_s: int, limit: int = 50) -> list[dict]:
    """A chat's messages since a moment (seconds), oldest first: the catch-up after the connection was down."""
    data = api(domain, token, "GET", "/open-apis/im/v1/messages",
               {"container_id_type": "chat", "container_id": chat_id, "start_time": str(since_s), "sort_type": "ByCreateTimeAsc", "page_size": min(limit, 50)})
    return list(data.get("items") or [])


def user_email(domain: str, token: str, open_id: str) -> str:
    """The email Lark shows for a member (needs a contact scope; empty when it can't be read)."""
    try:
        user = api(domain, token, "GET", f"/open-apis/contact/v3/users/{open_id}", {"user_id_type": "open_id"}).get("user") or {}
    except LarkError:
        return ""
    return str(user.get("enterprise_email") or user.get("email") or "")


def person(domain: str, token: str, open_id: str) -> dict:
    """What Lark shows of a member (a contact scope): their email and their other ids (user_id across the organization,
    union_id across the company's apps); {} when it can't be read."""
    try:
        user = api(domain, token, "GET", f"/open-apis/contact/v3/users/{open_id}", {"user_id_type": "open_id"}).get("user") or {}
    except LarkError:
        return {}
    return {key: str(value) for key, value in (("name", user.get("name")), ("email", user.get("enterprise_email") or user.get("email")),
                                               ("user_id", user.get("user_id")), ("union_id", user.get("union_id"))) if value}


def send(domain: str, token: str, chat_id: str, text: str) -> str:
    """A new message in a chat, as the agent's bot; its message id."""
    data = api(domain, token, "POST", "/open-apis/im/v1/messages", {"receive_id_type": "chat_id"}, {"receive_id": chat_id, "msg_type": "text", "content": json.dumps({"text": text[:30000]})}, timeout=20)
    return str(data.get("message_id") or "")


def find_chat(domain: str, token: str, name: str) -> str:
    """A chat the agent's bot is in, by its id (oc_…) or name (case ignored; an exact name first, else the only partial match)."""
    name = name.strip().lstrip("#")
    if name.startswith("oc_"):
        return name
    chats, page = [], None
    for _ in range(20):
        data = api(domain, token, "GET", "/open-apis/im/v1/chats", {"page_size": 100, "page_token": page})
        chats += [(str(item.get("chat_id")), str(item.get("name") or "")) for item in data.get("items") or []]
        page = data.get("page_token")
        if not data.get("has_more") or not page:
            break
    exact = [chat_id for chat_id, title in chats if title.lower() == name.lower()]
    partial = [chat_id for chat_id, title in chats if name.lower() in title.lower()]
    if len(exact) == 1 or (not exact and len(partial) == 1):
        return (exact or partial)[0]
    names = ", ".join(title for _, title in chats if title)[:1500]
    raise LarkError(f"{'several' if exact or partial else 'no'} chats you're in match \"{name}\" (yours: {names or 'none'})")


def reply(domain: str, token: str, message_id: str, text: str, in_thread: bool = False) -> str:
    """A reply to a message (quoted in the chat, or in its thread), as the agent's bot; its message id."""
    data = api(domain, token, "POST", f"/open-apis/im/v1/messages/{message_id}/reply", None, {"msg_type": "text", "content": json.dumps({"text": text[:30000]}), "reply_in_thread": in_thread}, timeout=20)
    return str(data.get("message_id") or "")


def upload_image(domain: str, token: str, image) -> str:
    """An image (uploads.SentFile) uploaded for a message (im/v1/images, the app's im:resource scope); its image_key."""
    from .uploads import multipart

    data = api(domain, token, "POST", "/open-apis/im/v1/images", raw=multipart({"image_type": "message"}, [("image", image)]), timeout=60)
    key = str(data.get("image_key") or "")
    if not key:
        raise LarkError(f"image {image.name}: no image_key")
    return key


def download(domain: str, token: str, message_id: str, key: str, kind: str, limit: int) -> bytes:
    """An image or file of a message sent to the bot (im/v1/messages/…/resources, the app's im:resource scope). `kind`:
    image or file. Lark answers an error as JSON instead of the file."""
    url = f"{domain.rstrip('/')}/open-apis/im/v1/messages/{urllib.parse.quote(message_id)}/resources/{urllib.parse.quote(key)}?type={kind}"
    request = urllib.request.Request(url, headers={"authorization": f"Bearer {token}"})
    try:
        with urllib.request.urlopen(request, timeout=60) as response:
            data = response.read(limit + 1)
            json_answer = "application/json" in str(response.headers.get("content-type") or "")
    except urllib.error.HTTPError as error:
        try:
            answer = json.loads(error.read() or b"{}")
        except ValueError:
            raise LarkError(f"file: HTTP {error.code}") from None
        raise LarkError(f"file: {answer.get('code')} {answer.get('msg') or ''}".strip()) from None
    except (urllib.error.URLError, TimeoutError, OSError) as error:
        raise LarkError(f"file: {type(error).__name__}") from None
    if json_answer:
        try:
            answer = json.loads(data or b"{}")
        except ValueError:
            answer = {}
        raise LarkError(f"file: {answer.get('code')} {answer.get('msg') or 'refused'}".strip())
    if len(data) > limit:
        raise LarkError("file: too large")
    return data


#-- Lark's file_type for an upload (im/v1/files): another file goes as a plain stream
FILE_TYPES = {"application/pdf": "pdf", "application/vnd.openxmlformats-officedocument.wordprocessingml.document": "doc",
              "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet": "xls"}


def upload_file(domain: str, token: str, file) -> str:
    """A document (uploads.SentFile) uploaded for a message (im/v1/files, the app's im:resource scope); its file_key."""
    from .uploads import multipart

    fields = {"file_type": FILE_TYPES.get(file.kind, "stream"), "file_name": file.name}
    data = api(domain, token, "POST", "/open-apis/im/v1/files", raw=multipart(fields, [("file", file)]), timeout=60)
    key = str(data.get("file_key") or "")
    if not key:
        raise LarkError(f"file {file.name}: no file_key")
    return key


def content_of(domain: str, token: str, file) -> tuple[str, str]:
    """A file (uploads.SentFile) uploaded, as the message that carries it: (msg_type, content). An image shows as one."""
    if file.image:
        return "image", json.dumps({"image_key": upload_image(domain, token, file)})
    return "file", json.dumps({"file_key": upload_file(domain, token, file)})


def send_file(domain: str, token: str, chat_id: str, file) -> str:
    """A file (uploads.SentFile) as a new message in a chat, as the agent's bot."""
    kind, content = content_of(domain, token, file)
    data = api(domain, token, "POST", "/open-apis/im/v1/messages", {"receive_id_type": "chat_id"}, {"receive_id": chat_id, "msg_type": kind, "content": content}, timeout=20)
    return str(data.get("message_id") or "")


def reply_file(domain: str, token: str, message_id: str, file) -> str:
    """A file (uploads.SentFile) as a reply to a message, as the agent's bot."""
    kind, content = content_of(domain, token, file)
    data = api(domain, token, "POST", f"/open-apis/im/v1/messages/{message_id}/reply", None, {"msg_type": kind, "content": content}, timeout=20)
    return str(data.get("message_id") or "")
