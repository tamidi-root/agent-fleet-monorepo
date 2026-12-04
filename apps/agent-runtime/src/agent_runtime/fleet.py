"""The agent's key socket, served by fleet-host (design/agent-runtime-plan.md §2).

The runtime never holds the agent's private keys: fleet-host opens and seals envelopes for it and hands it its
platform session. Writers and recipients are only trusted when the pinned company key vouches for them.
"""

from __future__ import annotations

import base64
import http.client
import json
import socket
from typing import Any


class KeySocketError(Exception):
    pass


class _UnixConnection(http.client.HTTPConnection):
    def __init__(self, path: str, timeout: float = 60) -> None:
        super().__init__("localhost", timeout=timeout)
        self._path = path

    def connect(self) -> None:
        sock = socket.socket(socket.AF_UNIX, socket.SOCK_STREAM)
        sock.settimeout(self.timeout)
        sock.connect(self._path)
        self.sock = sock


class KeySocket:
    def __init__(self, path: str) -> None:
        self.path = path

    def _call(self, method: str, url: str, body: Any = None) -> Any:
        conn = _UnixConnection(self.path)
        try:
            payload = json.dumps(body) if body is not None else None
            conn.request(method, url, body=payload, headers={"content-type": "application/json"})
            response = conn.getresponse()
            data = json.loads(response.read() or b"null")
        finally:
            conn.close()
        if response.status != 200:
            raise KeySocketError(data.get("error") if isinstance(data, dict) else str(data))
        return data

    def session(self) -> dict:
        return self._call("GET", "/session")

    def whoami(self) -> dict:
        return self._call("GET", "/whoami")

    def open(self, envelope: dict, context: str, writers: list[dict] | None = None) -> bytes:
        result = self._call("POST", "/open", {"envelope": envelope, "context": context, "writers": writers or []})
        return base64.b64decode(result["plaintext"])

    def open_json(self, envelope: dict, context: str, writers: list[dict] | None = None) -> Any:
        return json.loads(self.open(envelope, context, writers).decode("utf-8"))

    def seal(self, plaintext: bytes, context: str, recipients: list[dict] | None = None) -> dict:
        """Sealed for the company key and this agent, plus the endorsed agent keys named."""
        result = self._call("POST", "/seal", {"plaintext": base64.b64encode(plaintext).decode(), "context": context, "recipients": recipients or []})
        return result["envelope"]

    def seal_json(self, value: Any, context: str, recipients: list[dict] | None = None) -> dict:
        return self.seal(json.dumps(value).encode("utf-8"), context, recipients)

    # -- chat: the machine's chat watch (fleet-host chat/watch.ts) reads Slack and Lark for this agent -----------------

    def chat_accounts(self, accounts: list[dict]) -> None:
        """The agent's chat accounts, all of them each time (none: it is on no chat): what the machine's watch reads."""
        self._call("POST", "/chat/accounts", {"accounts": accounts})

    def chat_messages(self) -> list[dict]:
        """The messages the watch found for this agent, oldest first, until each is done (or given up)."""
        return list(self._call("GET", "/chat/messages").get("items") or [])

    def chat_done(self, item_id: str) -> None:
        self._call("POST", "/chat/done", {"id": item_id})

    def chat_failed(self, item_id: str) -> int:
        """One more failed try (dropped after three); the tries so far."""
        return int(self._call("POST", "/chat/failed", {"id": item_id}).get("tries") or 0)
