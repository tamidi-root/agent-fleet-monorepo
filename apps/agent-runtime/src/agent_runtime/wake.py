"""The agent's wake socket (common/realtime.ts AGENT_CHANNEL): the platform says at once that something waits for it.

One connection to the console's WebSocket, as the agent, on its own thread. A signal carries no content: INBOX asks the
loop to read its inbox now instead of at its next poll; WARM says the owner opened its chat, so a message is likely soon;
CONFIG says its config changed, so it is read now instead of at the next 15-minute poll; MEMORY says a shared memory
layer it reads has new ops, so they are fetched now (the same poll is the fallback).
The polls stay as they are (polling.py), the backup for a signal lost while the socket is down; after each (re)connect
the inbox is asked once, for what came meanwhile.

API Gateway closes a connection idle for 10 minutes, and any after 2 hours: a ping goes every few minutes, and the
socket is opened again, with a fresh token, before the 2 hours are up.
"""

from __future__ import annotations

import threading
import time
from collections.abc import Callable

from . import browser_relay as relay

CHANNEL = "agent"
INBOX = "INBOX"
WARM = "WARM"
#-- something in its config changed (design/chat-socket-plan.md §12): read it now
CONFIG = "CONFIG"
#-- a shared memory layer it reads has new ops (docs/shared-memory-plan.md): fetch them now
MEMORY = "MEMORY"
PING_EVERY_S = 4 * 60
#-- a connection is renewed after this long (API Gateway's limit is 2 hours)
RENEW_AFTER_S = 100 * 60
#-- waits after failed connects, longest last (the polls cover meanwhile)
RETRY_STEPS = (5, 15, 60, 300)


class WakeSocket:
    def __init__(self, url: str, token: Callable[[], str], on_signal: Callable[[str], None], log: Callable[[str], None]) -> None:
        self.url, self.token, self.on_signal, self.log = url, token, on_signal, log
        self.stopped = threading.Event()
        self.thread: threading.Thread | None = None
        self.connected = False

    def start(self) -> None:
        self.thread = threading.Thread(target=self.run, name="wake-socket", daemon=True)
        self.thread.start()

    def stop(self) -> None:
        self.stopped.set()

    def run(self) -> None:
        failures = 0
        while not self.stopped.is_set():
            try:
                socket = relay.ClaireSocket(self.url, self.token(), CHANNEL)
            except Exception as error:  # noqa: BLE001 - the polls cover until it connects
                if failures == 0:
                    self.log(f"wake socket: not connected ({error}); the inbox is polled meanwhile")
                self.stopped.wait(RETRY_STEPS[min(failures, len(RETRY_STEPS) - 1)])
                failures += 1
                continue
            if failures or not self.connected:
                self.log("wake socket: connected")
            failures = 0
            self.connected = True
            #-- what was signalled while it was down is read now: the inbox, and the config once
            self.on_signal(INBOX)
            self.on_signal(CONFIG)
            self.on_signal(MEMORY)
            try:
                self.listen(socket)
            except Exception as error:  # noqa: BLE001 - dropped: connect again
                self.log(f"wake socket: dropped ({error}); connecting again")
                self.stopped.wait(RETRY_STEPS[0])
            finally:
                socket.close()

    def listen(self, socket: relay.ClaireSocket) -> None:
        opened = pinged = time.time()
        while not self.stopped.is_set() and time.time() - opened < RENEW_AFTER_S:
            message = socket.receive(timeout=30)
            if isinstance(message, dict) and message.get("kind") in (INBOX, WARM, CONFIG, MEMORY):
                self.on_signal(message["kind"])
            if time.time() - pinged >= PING_EVERY_S:
                socket.ping()
                pinged = time.time()
