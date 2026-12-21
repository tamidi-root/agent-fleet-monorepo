"""Google Chat: the Chat API as the agent's own Chat app (design/chat-socket-plan.md §13).

Each agent is its own Chat app in a Google Cloud project of its own, set up by the tenant owner with a pasted script. One
service account does both jobs: it pulls the app's Pub/Sub subscription (gchat_bot.py) and acts as the app here (app
auth, scope chat.bot). With app auth a Chat app can send in a space it is in and download what was sent to it; it can't
read history, react or look people up.
"""

from __future__ import annotations

import json
import threading
import time
import urllib.error
import urllib.parse
import urllib.request

API = "https://chat.googleapis.com/v1"
UPLOAD = "https://chat.googleapis.com/upload/v1"
CHAT_SCOPE = "https://www.googleapis.com/auth/chat.bot"
PUBSUB_SCOPE = "https://www.googleapis.com/auth/pubsub"
#-- Chat takes 4,096 characters of text in a message; longer is sent in parts
MAX_TEXT = 4000
#-- a token this close to its end is renewed
TOKEN_MARGIN_S = 300


class GoogleChatError(Exception):
    def __init__(self, message: str, code: int = 0) -> None:
        super().__init__(message)
        self.code = code


def key_info(secret: dict) -> dict:
    """The service account key the tenant owner pasted (checked in the browser), as a dict."""
    try:
        info = json.loads(str(secret.get("serviceAccountKey") or ""))
    except ValueError:
        raise GoogleChatError("the service account key isn't JSON") from None
    if not isinstance(info, dict) or info.get("type") != "service_account":
        raise GoogleChatError("not a service account key")
    return info


def credentials(secret: dict, scope: str):
    """The service account's credentials for one scope (google-auth)."""
    from google.oauth2 import service_account

    try:
        return service_account.Credentials.from_service_account_info(key_info(secret), scopes=[scope])
    except ValueError as error:
        raise GoogleChatError(f"the service account key can't be used ({error})") from None


class AppAuth:
    """The Chat app's access token (app auth), renewed before it ends. Safe across threads."""

    def __init__(self, secret: dict) -> None:
        self.secret = secret
        self.lock = threading.Lock()
        self.creds = None

    def token(self) -> str:
        with self.lock:
            if self.creds is None:
                self.creds = credentials(self.secret, CHAT_SCOPE)
            expiry = getattr(self.creds, "expiry", None)
            left = (expiry.timestamp() - time.time()) if expiry else 0
            if not self.creds.token or left < TOKEN_MARGIN_S:
                from google.auth.exceptions import GoogleAuthError
                from google.auth.transport.requests import Request

                try:
                    self.creds.refresh(Request())
                except GoogleAuthError as error:
                    raise GoogleChatError(f"token: {type(error).__name__}", 401) from None
            return str(self.creds.token)


def call(auth: AppAuth, method: str, url: str, body: dict | None = None, timeout: float = 30) -> dict:
    """One Chat API call as the app; Google's own error (status and message) as GoogleChatError. No credential appears in
    an error."""
    data = json.dumps(body).encode() if body is not None else None
    request = urllib.request.Request(url, data=data, method=method, headers={"authorization": f"Bearer {auth.token()}",
                                                                            **({"content-type": "application/json; charset=utf-8"} if data else {})})
    return _answer(request, timeout)


def _answer(request: urllib.request.Request, timeout: float) -> dict:
    what = urllib.parse.urlparse(request.full_url).path.rsplit("/", 1)[-1][:60]
    try:
        with urllib.request.urlopen(request, timeout=timeout) as response:
            raw = response.read()
    except urllib.error.HTTPError as error:
        try:
            found = (json.loads(error.read() or b"{}").get("error") or {})
        except ValueError:
            found = {}
        raise GoogleChatError(f"{what}: {error.code} {found.get('status') or ''} {str(found.get('message') or '')[:200]}".strip(), error.code) from None
    except (urllib.error.URLError, TimeoutError, OSError) as error:
        raise GoogleChatError(f"{what}: {type(error).__name__}") from None
    try:
        answer = json.loads(raw or b"{}")
    except ValueError:
        raise GoogleChatError(f"{what}: not JSON") from None
    return answer if isinstance(answer, dict) else {}


def parts(text: str, size: int = MAX_TEXT) -> list[str]:
    """The text in parts Chat takes, cut at a line break when there is one."""
    out, rest = [], text
    while len(rest) > size:
        cut = rest.rfind("\n", 0, size)
        cut = cut if cut > size // 2 else size
        out.append(rest[:cut])
        rest = rest[cut:].lstrip("\n")
    return [*out, rest] if rest else out


def send(auth: AppAuth, space: str, text: str, thread: str | None = None, attachments: list[dict] | None = None) -> tuple[str, str]:
    """Text in a space as the app: in `thread` when given (a new thread when it is gone), else as a new message. The name of
    the last message sent and its thread."""
    if not space.startswith("spaces/"):
        raise ValueError("a space is named spaces/…")
    sent, sent_thread = "", thread or ""
    chunks = parts(text) or [""]
    for index, part in enumerate(chunks):
        body: dict = {"text": part}
        if sent_thread:
            body["thread"] = {"name": sent_thread}
        if attachments and index == len(chunks) - 1:
            body["attachment"] = attachments
        #-- the later parts follow the first into the thread it went to
        query = "?messageReplyOption=REPLY_MESSAGE_FALLBACK_TO_NEW_THREAD" if sent_thread else ""
        found = call(auth, "POST", f"{API}/{space}/messages{query}", body)
        sent = str(found.get("name") or sent)
        sent_thread = str((found.get("thread") or {}).get("name") or sent_thread)
    return sent, sent_thread


def upload(auth: AppAuth, space: str, file) -> dict:
    """A file (uploads.SentFile: an image or a document) uploaded to a space as the app: the attachment to send with a message."""
    boundary = f"fleet{int(time.time() * 1000)}"
    meta = json.dumps({"filename": file.name}).encode()
    body = (f"--{boundary}\r\ncontent-type: application/json; charset=utf-8\r\n\r\n".encode() + meta
            + f"\r\n--{boundary}\r\ncontent-type: {file.kind}\r\n\r\n".encode() + file.data + f"\r\n--{boundary}--\r\n".encode())
    request = urllib.request.Request(f"{UPLOAD}/{space}/attachments:upload?uploadType=multipart", data=body, method="POST",
                                     headers={"authorization": f"Bearer {auth.token()}", "content-type": f"multipart/related; boundary={boundary}"})
    found = _answer(request, 60)
    ref = found.get("attachmentDataRef")
    if not isinstance(ref, dict):
        raise GoogleChatError("upload: no attachment")
    return {"attachmentDataRef": ref}


def download(auth: AppAuth, resource: str, limit: int) -> bytes:
    """A file sent to the app (its attachmentDataRef.resourceName), at most `limit` bytes."""
    request = urllib.request.Request(f"{API}/media/{urllib.parse.quote(resource, safe='/')}?alt=media", headers={"authorization": f"Bearer {auth.token()}"})
    try:
        with urllib.request.urlopen(request, timeout=60) as response:
            data = response.read(limit + 1)
    except urllib.error.HTTPError as error:
        raise GoogleChatError(f"media: {error.code}", error.code) from None
    except (urllib.error.URLError, TimeoutError, OSError) as error:
        raise GoogleChatError(f"media: {type(error).__name__}") from None
    if len(data) > limit:
        raise GoogleChatError("media: too large")
    return data
