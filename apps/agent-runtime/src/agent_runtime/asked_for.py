"""What the agent asked a teammate for someone (docs/internal-channel-plan.md §6): the answer goes back where the question
was asked.

A asks B on Telegram; B asks C on the internal channel (message_agent); C answers B there; B answers A on Telegram. Each
thread B opens with a teammate keeps where its question came from (`origin`, as the asker's source gives it), so the turn
that reads the teammate's answer says what it says to A, where A asked, not back to C. Threads opened for the same
question (`ask`) are one group: the turn sees what each teammate has answered so far, and decides itself whether to tell A
now or wait for the rest. Kept in the agent's memory (meta), so it outlives a restart.
"""

from __future__ import annotations

import json
import time
from typing import Any

#-- kept: the newest threads, for a week
KEEP = 200
KEEP_DAYS = 7
META_KEY = "asked_for"


class AskedFor:
    def __init__(self, memory: Any) -> None:
        self.memory = memory

    def all(self) -> list[dict]:
        try:
            items = json.loads(self.memory.meta(META_KEY) or "[]")
        except (TypeError, ValueError):
            return []
        since = (time.time() - KEEP_DAYS * 86400) * 1000
        return [item for item in items if isinstance(item, dict) and item.get("thread") and int(item.get("at") or 0) >= since]

    def of(self, thread: str) -> dict | None:
        """The record of a thread opened for someone, or None."""
        return next((item for item in self.all() if item["thread"] == thread), None)

    def open(self, thread: str, to: str, name: str, said: str, origin: dict) -> None:
        """A thread just opened with teammate `to` for the asker `origin` names (Turns.asked_for gives it)."""
        item = {**origin, "thread": thread, "to": to, "name": name, "said": said[:600], "at": int(time.time() * 1000)}
        self.memory.set_meta(META_KEY, json.dumps([*[other for other in self.all() if other["thread"] != thread], item][-KEEP:], ensure_ascii=False))

    def group(self, item: dict) -> list[dict]:
        """Every thread opened for the same question, oldest first."""
        return [other for other in self.all() if other.get("ask") == item.get("ask")]
