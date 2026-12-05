"""The platform API, as one agent (an agent session from fleet-host's key socket)."""

from __future__ import annotations

import json
import time
import urllib.error
import urllib.request
from typing import Any

from .fleet import KeySocket


class PlatformError(Exception):
    def __init__(self, status: int, name: str, message: str) -> None:
        super().__init__(f"{status} {name}: {message}")
        self.status = status
        self.name = name


class BillOverdue(PlatformError):
    """The company's bill is unpaid past its due date: the platform refuses the agent's work until it's paid."""


#-- an overdue bill: the agent asks again after this long
BILL_OVERDUE_RETRY_S = 5 * 60


class Platform:
    def __init__(self, base_url: str, keys: KeySocket) -> None:
        self.base_url = base_url.rstrip("/")
        self.keys = keys
        self._session: dict | None = None
        #-- set by a BILL_OVERDUE answer: the agent pauses until then, then checks again
        self.paused_until = 0.0

    def paused(self) -> float:
        """Seconds left of a pause for an overdue bill (0: not paused)."""
        return max(0.0, self.paused_until - time.time())

    def _token(self, fresh: bool = False) -> str:
        if fresh or not self._session or self._session["expiresAt"] / 1000 - time.time() < 120:
            self._session = self.keys.session()
        return self._session["token"]

    def call(
        self, method: str, path: str, body: Any = None, timeout: float = 45, retry: bool = True, accept: str | None = None, headers: dict[str, str] | None = None,
    ) -> Any:
        data = json.dumps(body).encode() if body is not None else None
        request = urllib.request.Request(
            f"{self.base_url}{path}",
            data=data,
            method=method,
            headers={"content-type": "application/json", "authorization": f"Bearer {self._token()}", "user-agent": "fleet-runtime", **({"accept": accept} if accept else {}), **(headers or {})},
        )
        try:
            with urllib.request.urlopen(request, timeout=timeout) as response:
                text = response.read().decode() or "null"
                return json.loads(text)
        except urllib.error.HTTPError as error:
            text = error.read().decode() or "{}"
            try:
                info = json.loads(text)
            except json.JSONDecodeError:
                info = {"message": text}
            if error.code == 401 and retry:
                self._token(fresh=True)
                return self.call(method, path, body, timeout, retry=False, accept=accept, headers=headers)
            name = info.get("name", f"HTTP_{error.code}")
            if error.code == 402 and name == "BILL_OVERDUE":
                self.paused_until = time.time() + BILL_OVERDUE_RETRY_S
                raise BillOverdue(error.code, name, info.get("message", "")) from None
            raise PlatformError(error.code, name, info.get("message", "")) from None

    @staticmethod
    def put_bytes(url: str, data: bytes, content_type: str = "application/octet-stream") -> None:
        request = urllib.request.Request(url, data=data, method="PUT", headers={"content-type": content_type})
        with urllib.request.urlopen(request, timeout=120) as response:
            response.read()

    @staticmethod
    def get_bytes(url: str) -> bytes:
        with urllib.request.urlopen(urllib.request.Request(url), timeout=120) as response:
            return response.read()
