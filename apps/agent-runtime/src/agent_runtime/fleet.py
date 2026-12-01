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

    def sidecar(self, connector_id: str, credential: str | None) -> dict:
        """Starts (or keeps) the local MCP server of a connector offered to this agent: {url (localhost), started}."""
        return self._call("POST", "/sidecar", {"connectorId": connector_id, **({"credential": credential} if credential else {})})

    def seal_json(self, value: Any, context: str, recipients: list[dict] | None = None) -> dict:
        return self.seal(json.dumps(value).encode("utf-8"), context, recipients)
