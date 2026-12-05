"""How often the agent asks for something new: one strategy for every poll on this computer.

Each poll has a `BackoffConfig`: the waits after asks that found nothing, longest last. Something found: ask again at once
(more may wait behind it). Nothing: wait the next step, up to the last. `soon()`: something happened that may bring an
answer (a turn or a task ended), so the next ask comes within the first step, and the backoff starts over.

A poll that calls the platform is a Lambda call each time, so those back off the most; a poll on this computer only
(the key socket, a running turn's messages) can stay short."""

from __future__ import annotations

import threading
import time
from dataclasses import dataclass
from typing import Callable


@dataclass(frozen=True)
class BackoffConfig:
    #-- seconds to wait after 1, 2, 3... asks in a row that found nothing; the last repeats
    steps: tuple[float, ...]

    def __post_init__(self) -> None:
        if not self.steps or any(step < 0 for step in self.steps):
            raise ValueError("a backoff needs its steps, none negative")


#-- the platform's inbox (the console, other agents, tasks, reviews): one Lambda call per ask
INBOX = BackoffConfig((20, 60, 120, 240, 300))
#-- follow-ups in conversations under way (relay/since, the console's chat/replies): Lambda calls, but someone is talking
FOLLOW_UPS = BackoffConfig((10, 20, 60, 120, 300))
#-- the tenant owner's answer to a question a running task asked them (chat/replies, the attention card)
OWNER_ANSWER = BackoffConfig((10, 20, 30, 60))
#-- Slack, Lark and email messages the machine's chat watch kept (the key socket, on this computer)
CHANNELS = BackoffConfig((5, 10, 20, 30))
#-- messages for a running turn or task (in this process)
FEED = BackoffConfig((5,))


class Backoff:
    """When to ask next. `clock` is replaceable for tests; thread-safe."""

    def __init__(self, config: BackoffConfig, clock: Callable[[], float] | None = None) -> None:
        self.config = config
        self.clock = clock or (lambda: time.time())
        self.lock = threading.Lock()
        #-- the first ask is now
        self.at = 0.0
        self.misses = 0

    def due(self) -> bool:
        return self.clock() >= self.at

    def left(self) -> float:
        """Seconds until the next ask (0: now)."""
        return max(0.0, self.at - self.clock())

    def found(self, anything: bool) -> None:
        """The result of an ask: something (ask again at once) or nothing (wait the next step)."""
        with self.lock:
            now = self.clock()
            if anything:
                self.misses, self.at = 0, now
            else:
                steps = self.config.steps
                self.at = now + steps[min(self.misses, len(steps) - 1)]
                self.misses += 1

    def soon(self, now: bool = False) -> None:
        """Something happened that may bring an answer: the next ask within the first step (`now`: at once), starting over."""
        with self.lock:
            self.misses = 0
            self.at = min(self.at, self.clock() + (0 if now else self.config.steps[0]))

    def wait(self, stop: threading.Event | None = None) -> bool:
        """Sleeps until the next ask; False when `stop` was set meanwhile (for a poll on its own thread)."""
        left = self.left()
        if stop is not None:
            return not stop.wait(left)
        time.sleep(left)
        return True
