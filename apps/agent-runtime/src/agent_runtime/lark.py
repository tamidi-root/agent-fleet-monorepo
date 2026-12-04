"""Lark (or Feishu): the agent's own sign-in, run by the runtime.

Lark's MCP server (lark-mcp) can sign a user in itself, but it keeps the sign-in in the system keychain, which a
container doesn't have, and its sign-in page answers only while that one process runs. So the runtime does it: Lark's
OAuth with PKCE, the same endpoints lark-mcp uses, its answer caught on http://localhost:3000/callback (the redirect URL
the company's Lark app lists) inside this container, where the agent's own browser reaches it. The tokens go to the
agent's connector store; lark-mcp gets a fresh access token in USER_ACCESS_TOKEN each time it starts.
"""

from __future__ import annotations

import base64
import hashlib
import http.server
import json
import secrets
import threading
import time
import urllib.error
import urllib.parse
import urllib.request
from collections.abc import Callable

CALLBACK_HOST = "127.0.0.1"
CALLBACK_PORT = 3000
REDIRECT_URI = f"http://localhost:{CALLBACK_PORT}/callback"
SIGN_IN_SECONDS = 600
#-- refreshed when it has less than this left (a run can last a while)
REFRESH_MARGIN_S = 1800


class LarkError(Exception):
    pass


def _post_json(url: str, body: dict, timeout: float = 20) -> dict:
    request = urllib.request.Request(url, data=json.dumps(body).encode(), method="POST", headers={"content-type": "application/json; charset=utf-8"})
    try:
        with urllib.request.urlopen(request, timeout=timeout) as response:
            return json.loads(response.read() or b"{}")
    except urllib.error.HTTPError as error:
        try:
            return json.loads(error.read() or b"{}")
        except ValueError:
            raise LarkError(f"HTTP {error.code}") from None
    except (urllib.error.URLError, TimeoutError, ValueError) as error:
        raise LarkError(str(error)) from error


def tokens(answer: dict) -> dict:
    """Lark's token answer as kept: the access token, the refresh token and when each runs out."""
    if not answer.get("access_token"):
        raise LarkError(f"{answer.get('error') or answer.get('code') or 'refused'}: {answer.get('error_description') or answer.get('msg') or 'no token'}")
    now = time.time()
    kept = {"access": answer["access_token"], "expiresAt": now + float(answer.get("expires_in") or 7200), "scope": str(answer.get("scope") or "")}
    if answer.get("refresh_token"):
        kept["refresh"] = answer["refresh_token"]
        kept["refreshExpiresAt"] = now + float(answer.get("refresh_token_expires_in") or 0) if answer.get("refresh_token_expires_in") else None
    return kept


def exchange(domain: str, app_id: str, app_secret: str, code: str, verifier: str) -> dict:
    return tokens(_post_json(f"{domain}/open-apis/authen/v2/oauth/token", {
        "grant_type": "authorization_code", "client_id": app_id, "client_secret": app_secret, "code": code, "redirect_uri": REDIRECT_URI, "code_verifier": verifier,
    }))


def refresh(domain: str, app_id: str, app_secret: str, refresh_token: str) -> dict:
    """A new access token, and a new refresh token: Lark's is used once."""
    return tokens(_post_json(f"{domain}/open-apis/authen/v2/oauth/token", {
        "grant_type": "refresh_token", "client_id": app_id, "client_secret": app_secret, "refresh_token": refresh_token,
    }))


def fresh(kept: dict | None) -> bool:
    return bool(kept and kept.get("access") and float(kept.get("expiresAt") or 0) - time.time() > REFRESH_MARGIN_S)


class SignIn:
    """One sign-in: the page the agent opens, and the callback that catches Lark's answer (for SIGN_IN_SECONDS)."""

    def __init__(self, domain: str, app_id: str, app_secret: str, done: Callable[[dict], None], log: Callable[[str], None], scopes: str = "") -> None:
        self.domain = domain.rstrip("/")
        #-- user scopes asked for, space-separated (offline_access: a refresh token); each must be enabled in the app, or Lark refuses
        self.scopes = " ".join(scopes.replace(",", " ").split())
        self.app_id = app_id
        self.app_secret = app_secret
        self.done = done
        self.log = log
        self.state = secrets.token_urlsafe(24)
        self.verifier = secrets.token_urlsafe(64)
        self.result: str | None = None
        self.server: http.server.HTTPServer | None = None
        self.timer: threading.Timer | None = None

    @property
    def url(self) -> str:
        challenge = base64.urlsafe_b64encode(hashlib.sha256(self.verifier.encode()).digest()).rstrip(b"=").decode()
        query = urllib.parse.urlencode({
            "client_id": self.app_id, "response_type": "code", "redirect_uri": REDIRECT_URI, "state": self.state, "code_challenge": challenge, "code_challenge_method": "S256",
            **({"scope": self.scopes} if self.scopes else {}),
        })
        return f"{self.domain}/open-apis/authen/v1/authorize?{query}"

    def finish(self, query: dict) -> tuple[int, str]:
        """Lark's answer on the callback: the code exchanged and kept, or why not (shown in the agent's browser)."""
        if (query.get("state") or [""])[0] != self.state:
            return 400, "This sign-in link is not the current one. Ask for a new one with lark_sign_in."
        if query.get("error"):
            self.result = f"refused: {query['error'][0]}"
            hint = " A scope asked for may not be enabled in the app: sign in again without it, or ask the owner to enable it." if self.scopes else ""
            return 400, f"Lark refused the sign-in ({query['error'][0]}).{hint}"
        code = (query.get("code") or [""])[0]
        if not code:
            return 400, "No authorization code came back."
        try:
            kept = exchange(self.domain, self.app_id, self.app_secret, code, self.verifier)
        except LarkError as error:
            self.result = f"failed: {error}"
            return 502, f"Signing in failed: {error}"
        self.done(kept)
        self.result = "signed in" + ("" if kept.get("refresh") else " (no refresh token: the app lacks offline_access, so it lasts about 2 hours)")
        return 200, ("Signed in to Lark. You can close this tab.\nLark tools already loaded in a piece of work keep the sign-in they started "
                     "with: the new one is used from your next piece of work (connect_connector's check call uses it now).")

    def start(self) -> None:
        sign_in = self

        class Handler(http.server.BaseHTTPRequestHandler):
            def do_GET(self) -> None:  # noqa: N802 - the standard library's name
                parsed = urllib.parse.urlparse(self.path)
                if parsed.path != "/callback":
                    self.send_response(404)
                    self.end_headers()
                    return
                status, text = sign_in.finish(urllib.parse.parse_qs(parsed.query))
                body = f"<!doctype html><meta charset=utf-8><title>Lark</title><p>{text}</p>".encode()
                self.send_response(status)
                self.send_header("content-type", "text/html; charset=utf-8")
                self.send_header("content-length", str(len(body)))
                self.end_headers()
                self.wfile.write(body)
                if status == 200 or sign_in.result:
                    threading.Thread(target=sign_in.stop, daemon=True).start()

            def log_message(self, *args) -> None:  # the query holds the code: nothing in the log
                pass

        try:
            self.server = http.server.HTTPServer((CALLBACK_HOST, CALLBACK_PORT), Handler)
        except OSError as error:
            raise LarkError(f"localhost:{CALLBACK_PORT} is taken ({error}): stop what runs there and try again") from error
        threading.Thread(target=self.server.serve_forever, daemon=True, name="lark-sign-in").start()
        self.timer = threading.Timer(SIGN_IN_SECONDS, self.stop)
        self.timer.daemon = True
        self.timer.start()

    def stop(self) -> None:
        """Nothing outlives a sign-in: the listener on localhost:3000 closes and its timer is cancelled, once it is done,
        refused, timed out or replaced by a new one. No other process is started for it."""
        timer, self.timer = self.timer, None
        if timer and timer is not threading.current_thread():
            timer.cancel()
        server, self.server = self.server, None
        if server:
            server.shutdown()
            server.server_close()


# -- the Lark API with the agent's own token ---------------------------------------------------------------------------

def api(domain: str, token: str, method: str, path: str, params: dict | None = None, body: dict | None = None, timeout: float = 15) -> dict:
    """One Open API call as the agent; Lark's own error (code and msg) as LarkError."""
    url = f"{domain.rstrip('/')}{path}" + (f"?{urllib.parse.urlencode({k: v for k, v in params.items() if v is not None})}" if params else "")
    data = json.dumps(body).encode() if body is not None else None
    request = urllib.request.Request(url, data=data, method=method, headers={"authorization": f"Bearer {token}", "content-type": "application/json; charset=utf-8"})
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


def whoami(domain: str, token: str) -> tuple[str, str]:
    """The open_id of the account the token signs in, and its organization (tenant key)."""
    data = api(domain, token, "GET", "/open-apis/authen/v1/user_info")
    return str(data["open_id"]), str(data.get("tenant_key") or "")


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
    """A new message in a chat, as the agent; its message id."""
    data = api(domain, token, "POST", "/open-apis/im/v1/messages", {"receive_id_type": "chat_id"}, {"receive_id": chat_id, "msg_type": "text", "content": json.dumps({"text": text[:30000]})}, timeout=20)
    return str(data.get("message_id") or "")


def find_chat(domain: str, token: str, name: str) -> str:
    """A chat the agent is in, by its id (oc_…) or name (case ignored; an exact name first, else the only partial match)."""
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
    """A reply to a message (quoted in the chat, or in its thread), as the agent; its message id."""
    data = api(domain, token, "POST", f"/open-apis/im/v1/messages/{message_id}/reply", None, {"msg_type": "text", "content": json.dumps({"text": text[:30000]}), "reply_in_thread": in_thread}, timeout=20)
    return str(data.get("message_id") or "")
