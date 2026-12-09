"""Remote control of this agent's browser (common/browser-session.ts): when a captcha needs a person, the owner takes over.

The agent's own Chromium (started by its browser tool) is watched and driven through a second DevTools connection:
Chrome's screencast gives the page as JPEG frames, and the owner's mouse and keys come back as real input events. Both go
over the console's WebSocket, on the browser channel, relayed by the platform; each message is encrypted with the
session's key, which only this agent and the owner's console have (it travels in the agent's sealed chat message).
The owner picks the picture's quality (medium at first) and may turn on the page's sound (off at first): it is recorded
from the agent's sound card (sound.py) only while it is on.
"""

from __future__ import annotations

import base64
import json
import os
import re
import secrets
import threading
import time
import urllib.request
from collections.abc import Callable
from typing import Any

CHANNEL = "browser"
#-- the owner's choice of picture: the largest size, the JPEG qualities (the next one when a frame is too big), and the
#-- least time between frames (bigger pictures come less often)
PRESETS = {
    "low": {"width": 1024, "height": 768, "qualities": (45, 35, 25), "gap_s": 0.25},
    "medium": {"width": 1600, "height": 900, "qualities": (65, 55, 45), "gap_s": 0.33},
    "high": {"width": 1920, "height": 1080, "qualities": (85, 75, 65), "gap_s": 0.5},
}
DEFAULT_QUALITY = "medium"
#-- a frame goes in parts: API Gateway closes the socket on a WebSocket frame over 32 KB (each message here is one frame),
#-- and a part's sealed base64 is ~4/3 of it, plus the message around it
PART_CHARS = 22_000
MAX_FRAME_BYTES = 32_768
MAX_PARTS = 24
PING_EVERY_S = 60
#-- keys whose DevTools events need their Windows key code (the rest are typed as text)
KEY_CODES = {"Backspace": 8, "Tab": 9, "Enter": 13, "Escape": 27, " ": 32, "PageUp": 33, "PageDown": 34, "End": 35, "Home": 36,
             "ArrowLeft": 37, "ArrowUp": 38, "ArrowRight": 39, "ArrowDown": 40, "Delete": 46}
BUTTONS = {"left": 1, "right": 2, "middle": 4}


class RelayError(Exception):
    pass


def socket_url(api: str) -> str:
    """The console's WebSocket: wss.<domain> beside api.<domain>, or the local backend's own port."""
    return re.sub(r"^https://api\.", "wss://wss.", api) if re.match(r"^https://api\.", api) else re.sub(r"^http", "ws", api)


def b64url(data: bytes) -> str:
    return base64.urlsafe_b64encode(data).decode().rstrip("=")


def unb64url(text: str) -> bytes:
    return base64.urlsafe_b64decode(text + "=" * (-len(text) % 4))


def new_key() -> str:
    return b64url(secrets.token_bytes(32))


def seal(key: str, session: str, sender: str, value: Any) -> tuple[str, str]:
    from cryptography.hazmat.primitives.ciphers.aead import AESGCM

    nonce = secrets.token_bytes(12)
    data = AESGCM(unb64url(key)).encrypt(nonce, json.dumps(value, separators=(",", ":")).encode(), f"{session}|{sender}".encode())
    return b64url(nonce), b64url(data)


def unseal(key: str, session: str, sender: str, nonce: str, data: str) -> Any:
    from cryptography.hazmat.primitives.ciphers.aead import AESGCM

    return json.loads(AESGCM(unb64url(key)).decrypt(unb64url(nonce), unb64url(data), f"{session}|{sender}".encode()))


def debugging_port(proc: str = "/proc") -> int | None:
    """The DevTools port of the browser the agent's browser tool started (it runs only while the agent uses it)."""
    for pid in os.listdir(proc):
        if not pid.isdigit():
            continue
        try:
            with open(os.path.join(proc, pid, "cmdline"), "rb") as handle:
                args = handle.read().split(b"\0")
        except OSError:
            continue
        for arg in args:
            if arg.startswith(b"--remote-debugging-port="):
                port = arg.split(b"=", 1)[1]
                if port.isdigit() and int(port) > 0:
                    return int(port)
    return None


def page_target(port: int) -> dict:
    """The tab the agent is on: the first page DevTools lists (the most recently used)."""
    with urllib.request.urlopen(f"http://127.0.0.1:{port}/json/list", timeout=5) as response:
        targets = json.load(response)
    pages = [target for target in targets if target.get("type") == "page" and not str(target.get("url", "")).startswith("devtools://")]
    if not pages:
        raise RelayError("the browser has no open page")
    return pages[0]


def address(text: str) -> str | None:
    """What the owner typed in the address bar, as a web address (https:// when they left it out); None when it isn't one."""
    text = text.strip()
    if not text or any(character.isspace() for character in text):
        return None
    if not re.match(r"^[a-zA-Z][a-zA-Z0-9+.-]*:", text) or re.match(r"^[^/:]+:\d+(/|$)", text):
        text = f"https://{text}"
    return text[:2000] if re.match(r"^https?://[^/\s]", text, re.IGNORECASE) else None


def input_commands(event: dict, width: float, height: float, pressed: dict) -> list[tuple[str, dict]]:
    """The DevTools input commands for one of the owner's events (x and y are 0..1 of the frame; `pressed` tracks the held
    mouse button, so a drag moves with it held)."""
    kind = event.get("type")
    if kind in ("move", "down", "up", "wheel"):
        x = max(0.0, min(1.0, float(event.get("x", 0)))) * width
        y = max(0.0, min(1.0, float(event.get("y", 0)))) * height
        if kind == "wheel":
            return [("Input.dispatchMouseEvent", {"type": "mouseWheel", "x": x, "y": y, "deltaX": float(event.get("dx", 0)), "deltaY": float(event.get("dy", 0))})]
        button = event.get("button") if event.get("button") in BUTTONS else "left"
        if kind == "move":
            held = pressed.get("button")
            return [("Input.dispatchMouseEvent", {"type": "mouseMoved", "x": x, "y": y, **({"button": held, "buttons": BUTTONS[held]} if held else {})})]
        if kind == "down":
            pressed["button"] = button
            return [("Input.dispatchMouseEvent", {"type": "mousePressed", "x": x, "y": y, "button": button, "buttons": BUTTONS[button], "clickCount": 1})]
        pressed.pop("button", None)
        return [("Input.dispatchMouseEvent", {"type": "mouseReleased", "x": x, "y": y, "button": button, "buttons": 0, "clickCount": 1})]
    if kind == "key":
        key, code = str(event.get("key", ""))[:32], str(event.get("code", ""))[:32]
        text = str(event.get("text") or "")
        params: dict = {"key": key, "code": code}
        if key in KEY_CODES:
            params["windowsVirtualKeyCode"] = KEY_CODES[key]
        if not event.get("down"):
            return [("Input.dispatchKeyEvent", {"type": "keyUp", **params})]
        if len(text) == 1:
            return [("Input.dispatchKeyEvent", {"type": "keyDown", "text": text, **params})]
        return [("Input.dispatchKeyEvent", {"type": "rawKeyDown", **params})]
    return []


class ClaireSocket:
    """The console's WebSocket protocol (ClaireJS): READY, a channel join, then plain messages on the channel."""

    def __init__(self, url: str, token: str, channel: str = CHANNEL) -> None:
        from websockets.sync.client import connect

        self.channel = channel
        self.ws = connect(f"{url}?token={urllib.request.quote(token)}", open_timeout=15, close_timeout=5, max_size=None)
        self.lock = threading.Lock()
        self.raw({"type": "__READY__", "data": ""})
        self.expect("__READY__")
        self.raw({"type": "__CHANNEL_JOIN__", "data": [channel]})
        joined = self.expect("__CHANNEL_JOIN__")
        if channel not in (joined.get("data") or []):
            raise RelayError(f"the platform didn't let this agent on the {channel} channel")

    def raw(self, message: dict) -> None:
        with self.lock:
            self.ws.send(json.dumps(message))

    def expect(self, kind: str, timeout: float = 15) -> dict:
        deadline = time.time() + timeout
        while time.time() < deadline:
            message = json.loads(self.ws.recv(timeout=max(0.1, deadline - time.time())))
            if message.get("type") == kind:
                return message
        raise RelayError(f"no {kind} from the platform")

    def send(self, message: dict) -> None:
        self.raw({"type": "__PLAIN__", "data": {"channel": self.channel, "message": message}})

    def receive(self, timeout: float) -> dict | None:
        """The next message on the channel, or None when nothing came in time (pings are answered by the platform)."""
        try:
            frame = json.loads(self.ws.recv(timeout=timeout))
        except TimeoutError:
            return None
        if frame.get("type") == "__PLAIN__" and (frame.get("data") or {}).get("channel") == self.channel:
            return frame["data"].get("message")
        return None

    def ping(self) -> None:
        self.raw({"type": "__PING_PONG__", "data": int(time.time() * 1000)})

    def close(self) -> None:
        try:
            self.ws.close()
        except Exception:  # noqa: BLE001 - closing is best effort
            pass


class DevTools:
    """A second DevTools connection to the agent's page: commands are sent without waiting; events go to `on_event`."""

    def __init__(self, ws_url: str, on_event: Callable[[dict], None]) -> None:
        from websockets.sync.client import connect

        self.ws = connect(ws_url, open_timeout=10, close_timeout=3, max_size=None)
        self.lock = threading.Lock()
        self.next_id = 0
        self.on_event = on_event
        self.closed = threading.Event()
        self.reader = threading.Thread(target=self.read, name="devtools", daemon=True)
        self.reader.start()

    def send(self, method: str, params: dict | None = None) -> None:
        with self.lock:
            self.next_id += 1
            self.ws.send(json.dumps({"id": self.next_id, "method": method, "params": params or {}}))

    def read(self) -> None:
        try:
            for raw in self.ws:
                message = json.loads(raw)
                if "method" in message:
                    self.on_event(message)
        except Exception:  # noqa: BLE001 - the page went away; the relay notices
            pass
        finally:
            self.closed.set()

    def close(self) -> None:
        try:
            self.ws.close()
        except Exception:  # noqa: BLE001
            pass


class Relay:
    """One hand-over: streams the page to the owner once they join, plays their input back, until it ends."""

    def __init__(self, socket: ClaireSocket, port: int, target: dict, session: str, key: str, expires_at: float, log: Callable[[str], None]) -> None:
        self.socket = socket
        self.session = session
        self.key = key
        self.expires_at = expires_at
        self.log = log
        self.width, self.height = 1920.0, 1080.0
        self.url = ""
        self.peer = False
        self.preset = DEFAULT_QUALITY
        self.quality = 0
        self.frame_id = 0
        self.sound = False
        self.audio_seq = 0
        self.last_frame = 0.0
        self.pressed: dict = {}
        self.inputs = 0
        from .sound import Recorder

        self.recorder = Recorder(self.on_sound)
        self.port = port
        #-- the browser's tabs (id → title and address), and the ones the owner has been on, the shown one last. Only the
        #-- shown tab is streamed. A tab the page opens (a link to a new tab, a sign-in popup) is shown at once; when the
        #-- shown tab closes, the one before it is.
        self.tabs: dict[str, dict] = {}
        self.seen: list[str] = []
        self.opened: list[str] = []
        self.opening = False
        self.tabs_changed = True
        self.lock = threading.Lock()
        self.devtools: DevTools | None = None
        with urllib.request.urlopen(f"http://127.0.0.1:{port}/json/list", timeout=5) as response:
            self.before = {str(item.get("id")) for item in json.load(response)}
        self.show(str(target["id"]))
        with urllib.request.urlopen(f"http://127.0.0.1:{port}/json/version", timeout=5) as response:
            browser_url = json.load(response)["webSocketDebuggerUrl"]
        self.browser = DevTools(browser_url, self.on_browser)
        self.browser.send("Target.setDiscoverTargets", {"discover": True})

    @property
    def shown(self) -> str:
        return self.seen[-1] if self.seen else ""

    def show(self, target_id: str) -> None:
        """Stream this tab from now on, in front, with the owner's input going to it; the tab shown before stops streaming."""
        if self.devtools:
            try:
                self.devtools.send("Page.stopScreencast")
            except Exception:  # noqa: BLE001 - the tab may be gone
                pass
            self.devtools.close()
        self.devtools = DevTools(f"ws://127.0.0.1:{self.port}/devtools/page/{target_id}", self.on_devtools)
        self.devtools.send("Page.enable")
        self.devtools.send("Page.bringToFront")
        if target_id in self.seen:
            self.seen.remove(target_id)
        self.seen.append(target_id)
        self.url, self.pressed, self.tabs_changed = (self.tabs.get(target_id) or {}).get("url", ""), {}, True
        if self.peer:
            self.start_screencast()

    def on_browser(self, message: dict) -> None:
        method, params = message.get("method"), message.get("params") or {}
        info = params.get("targetInfo") or {}
        target_id = str(info.get("targetId") or params.get("targetId") or "")
        with self.lock:
            if method in ("Target.targetCreated", "Target.targetInfoChanged") and info.get("type") == "page" and not str(info.get("url", "")).startswith("devtools://"):
                if target_id not in self.tabs and method == "Target.targetCreated" and target_id not in self.before and (info.get("openerId") or self.opening):
                    self.opening = False
                    self.opened.append(target_id)
                self.tabs[target_id] = {"id": target_id, "title": str(info.get("title") or "")[:200], "url": str(info.get("url") or "")[:2000]}
                self.tabs_changed = True
            elif method == "Target.targetDestroyed" and target_id in self.tabs:
                del self.tabs[target_id]
                if target_id in self.seen[:-1]:
                    self.seen.remove(target_id)
                self.tabs_changed = True

    def follow_tabs(self) -> bool:
        """A tab the page opened is shown; when the shown tab is gone, the one before it. False when no tab is left."""
        with self.lock:
            opened, self.opened = self.opened, []
        for target_id in opened:
            if target_id != self.shown:
                self.log("browser hand-over: a new tab opened; showing it")
                self.show(target_id)
        if not self.devtools.closed.is_set():
            return True
        if self.seen:
            self.seen.pop()
        while True:
            with self.lock:
                left = [target_id for target_id in self.seen if target_id in self.tabs] or list(self.tabs)
            if not left:
                return False
            try:
                self.show(left[-1])
                return True
            except Exception:  # noqa: BLE001 - that tab is gone too
                with self.lock:
                    self.tabs.pop(left[-1], None)
                    if left[-1] in self.seen:
                        self.seen.remove(left[-1])

    def send_tabs(self) -> None:
        """The tabs, to the owner, when they changed."""
        if not self.peer or not self.tabs_changed:
            return
        with self.lock:
            self.tabs_changed = False
            tabs = list(self.tabs.values())
        self.send_sealed("tabs", {"tabs": tabs, "shown": self.shown})

    def command(self, command: dict) -> None:
        """The owner's tab command: show, open or close a tab, or move the shown one."""
        action = command.get("action")
        if action == "show" and command.get("id") in self.tabs and command.get("id") != self.shown:
            self.show(str(command["id"]))
        elif action == "close" and command.get("id") in self.tabs and len(self.tabs) > 1:
            #-- the last tab stays: the agent goes on from a page
            self.browser.send("Target.closeTarget", {"targetId": str(command["id"])})
        elif action == "open":
            with self.lock:
                self.opening = True
            self.browser.send("Target.createTarget", {"url": "about:blank"})
        elif action == "go" and (url := address(str(command.get("url") or ""))):
            self.devtools.send("Page.navigate", {"url": url})
        elif action in ("back", "forward"):
            self.devtools.send("Runtime.evaluate", {"expression": f"history.{action}()"})
        elif action == "reload":
            self.devtools.send("Page.reload")

    def start_screencast(self) -> None:
        preset = PRESETS[self.preset]
        self.devtools.send("Page.startScreencast", {"format": "jpeg", "quality": preset["qualities"][self.quality], "maxWidth": preset["width"], "maxHeight": preset["height"], "everyNthFrame": 1})

    def send_sealed(self, kind: str, value: dict) -> None:
        nonce, data = seal(self.key, self.session, "agent", value)
        if len(data) + 200 > MAX_FRAME_BYTES:
            #-- the platform would close the socket on it
            self.log(f"browser hand-over: a {kind} too big for the socket wasn't sent")
            return
        try:
            self.socket.send({"session": self.session, "kind": kind, "nonce": nonce, "data": data})
        except Exception as error:  # noqa: BLE001 - the socket loop notices a closed socket
            self.log(f"browser hand-over: a {kind} wasn't sent ({error})")

    def send_frame(self, jpeg: str) -> bool:
        """The page's picture, in parts small enough for the socket; False when it's too big even so."""
        parts = [jpeg[start:start + PART_CHARS] for start in range(0, len(jpeg), PART_CHARS)] or [""]
        if len(parts) > MAX_PARTS:
            return False
        self.frame_id += 1
        for index, part in enumerate(parts):
            self.send_sealed("frame", {"id": self.frame_id, "part": index, "parts": len(parts), "jpeg": part, "width": self.width, "height": self.height,
                                       "quality": self.preset, "tab": self.shown, **({"url": self.url[:500]} if self.url else {})})
        return True

    def on_sound(self, chunk: bytes) -> None:
        if not self.sound:
            return
        from .sound import RATE

        self.audio_seq += 1
        self.send_sealed("audio", {"seq": self.audio_seq, "rate": RATE, "pcm": base64.b64encode(chunk).decode()})

    def apply(self, settings: dict) -> None:
        """The owner's settings: the picture's quality (the screencast starts again at it) and the sound, on or off."""
        preset = settings.get("quality")
        if preset in PRESETS and preset != self.preset:
            self.preset, self.quality = preset, 0
            if self.peer:
                self.devtools.send("Page.stopScreencast")
                self.start_screencast()
        sound = settings.get("sound") is True
        if sound and not self.sound:
            if self.recorder.start():
                self.sound = True
                self.log("browser hand-over: the owner turned the sound on")
            else:
                #-- no sound card here: the owner's console says so
                self.send_sealed("audio", {"seq": 0, "rate": 0, "sound": False})
        elif not sound and self.sound:
            self.sound = False
            self.recorder.stop()

    def on_devtools(self, message: dict) -> None:
        method, params = message.get("method"), message.get("params") or {}
        if method == "Page.frameNavigated" and not (params.get("frame") or {}).get("parentId"):
            self.url = str((params.get("frame") or {}).get("url") or "")
        elif method == "Page.screencastFrame":
            metadata = params.get("metadata") or {}
            self.width = float(metadata.get("deviceWidth") or self.width)
            self.height = float(metadata.get("deviceHeight") or self.height)
            if not self.send_frame(str(params.get("data", ""))) and self.quality < len(PRESETS[self.preset]["qualities"]) - 1:
                #-- too big even in parts: a lower JPEG quality from now on
                self.quality += 1
                self.start_screencast()
            #-- the next frame comes only after this ack: waiting here keeps it to a few a second
            gap = PRESETS[self.preset]["gap_s"] - (time.time() - self.last_frame)
            if gap > 0:
                time.sleep(gap)
            self.last_frame = time.time()
            self.devtools.send("Page.screencastFrameAck", {"sessionId": params.get("sessionId")})

    def play(self, batch: list) -> None:
        started = time.time()
        for event in batch[:500]:
            if not isinstance(event, dict):
                continue
            #-- the owner's timing, kept: a mouse path is replayed as it was moved
            wait = float(event.get("t", 0)) / 1000 - (time.time() - started)
            if 0 < wait < 2:
                time.sleep(wait)
            for method, params in input_commands(event, self.width, self.height, self.pressed):
                self.devtools.send(method, params)
                self.inputs += 1

    def run(self) -> str:
        """Until the owner ends it, it expires, or the page is gone; returns who ended it."""
        self.socket.send({"session": self.session, "kind": "join"})
        pinged = time.time()
        try:
            while time.time() < self.expires_at:
                if not self.follow_tabs():
                    return "page-closed"
                self.send_tabs()
                if time.time() - pinged > PING_EVERY_S:
                    self.socket.ping()
                    pinged = time.time()
                message = self.socket.receive(timeout=0.5)
                if not message or message.get("session") != self.session:
                    continue
                kind = message.get("kind")
                if kind == "end":
                    return str(message.get("reason") or "ended")
                if kind in ("peer",) or (kind == "joined" and message.get("reason") == "peer"):
                    if not self.peer:
                        self.peer = True
                        self.log("browser hand-over: the owner is watching")
                        self.tabs_changed = True
                        self.start_screencast()
                elif kind == "tab" and message.get("nonce") and message.get("data"):
                    try:
                        command = unseal(self.key, self.session, "owner", message["nonce"], message["data"])
                    except Exception:  # noqa: BLE001 - not from the owner: ignored
                        continue
                    if isinstance(command, dict):
                        self.command(command)
                elif kind == "input" and message.get("nonce") and message.get("data"):
                    try:
                        batch = unseal(self.key, self.session, "owner", message["nonce"], message["data"])
                    except Exception:  # noqa: BLE001 - not from the owner: ignored
                        continue
                    if isinstance(batch, list):
                        self.play(batch)
                elif kind == "settings" and message.get("nonce") and message.get("data"):
                    try:
                        settings = unseal(self.key, self.session, "owner", message["nonce"], message["data"])
                    except Exception:  # noqa: BLE001 - not from the owner: ignored
                        continue
                    if isinstance(settings, dict):
                        self.apply(settings)
            return "expired"
        finally:
            self.sound = False
            self.recorder.stop()
            try:
                self.devtools.send("Page.stopScreencast")
            except Exception:  # noqa: BLE001
                pass
            self.devtools.close()
            self.browser.close()
