"""The agent's slow upkeep, off its main loop: the main loop takes the chats and hands out work, and never waits on a model,
a connector check, a memory compaction or an upload. Chores run in lanes: a lane's chores run in order, one at a time (they
share what they change: memory, the connectors, the team's messages in the order they came); lanes run side by side. A chore
already waiting by the same name isn't queued twice."""
from __future__ import annotations

import queue
import threading
import traceback
from typing import Callable

#-- what each lane keeps to itself
MEMORY = "memory"  # the memory database, its snapshot and the shared layers
CONNECTORS = "connectors"  # the connector list: its checks and the secretary's keeper
INBOX = "inbox"  # the team's messages and reviews, in the order they came
ASKS = "asks"  # reminders on unanswered questions
KNOWLEDGE = "knowledge"  # the projects' knowledge read at a config change


class Chores:
    def __init__(self, log: Callable[[str], None]) -> None:
        self.log = log
        self.waiting: set[str] = set()
        self.lock = threading.Lock()
        self.lanes: dict[str, queue.Queue[tuple[str, Callable[[], None]]]] = {}

    def add(self, lane: str, name: str, chore: Callable[[], None]) -> bool:
        """Runs it soon, after the chores before it in its lane. False when one by that name is waiting (or running)."""
        with self.lock:
            if name in self.waiting:
                return False
            self.waiting.add(name)
            line = self.lanes.get(lane)
            if line is None:
                line = self.lanes[lane] = queue.Queue()
                threading.Thread(target=self._run, args=(line,), name=f"chores-{lane}", daemon=True).start()
        line.put((name, chore))
        return True

    def _run(self, line: queue.Queue[tuple[str, Callable[[], None]]]) -> None:
        while True:
            name, chore = line.get()
            try:
                chore()
            except Exception as error:  # noqa: BLE001 - one failed chore never stops the agent; its next turn tries again
                self.log(f"{name}: {type(error).__name__}: {str(error)[:300]}")
                traceback.print_exc()
            finally:
                with self.lock:
                    self.waiting.discard(name)
