"""DevTools for the agent's own browser: its console, its network requests, and JavaScript run in its page.

The browser tool (OpenHands' browser-use) clicks, types and reads a page, but doesn't show why a page is broken: an error
in its console, a request that failed. A watcher here attaches to the agent's Chromium over DevTools (the same port as the
hand-over's relay, browser_relay.debugging_port) as soon as it is open, and keeps each tab's recent console messages and
requests, like a DevTools panel open from the start; four tools read them, and run JavaScript in the page.
"""

from __future__ import annotations

import json
import threading
import time
import urllib.request
from collections import deque
from collections.abc import Callable
from typing import Any

from .browser_relay import debugging_port

#-- what a tab keeps: its latest console messages and requests
KEEP_CONSOLE = 500
KEEP_REQUESTS = 500
#-- what a tool shows at most: lines, characters of a body, of an evaluated result, of a message
DEFAULT_LIMIT = 50
MAX_LIMIT = 300
MAX_BODY = 8000
MAX_RESULT = 8000
MAX_MESSAGE = 1000
#-- how often the watcher looks for a browser while none is open: often, so it attaches before the first page loads
POLL_S = 0.1
CALL_TIMEOUT_S = 15
LEVELS = {"error": 0, "warning": 1, "info": 2, "log": 2, "debug": 3, "verbose": 3}


class DevToolsError(Exception):
    pass


class Connection:
    """One DevTools WebSocket: `call` waits for a command's result; events go to `on_event`, on the reader's thread."""

    def __init__(self, ws_url: str, on_event: Callable[[dict], None]) -> None:
        from websockets.sync.client import connect

        self.ws = connect(ws_url, open_timeout=10, close_timeout=3, max_size=None)
        self.on_event = on_event
        self.lock = threading.Lock()
        self.next_id = 0
        self.waiting: dict[int, list] = {}
        self.closed = threading.Event()
        threading.Thread(target=self.read, name="devtools-watch", daemon=True).start()

    def send(self, method: str, params: dict | None = None, answer: bool = False) -> int:
        """Sends a command; its answer is kept only when `answer` (for `call`)."""
        with self.lock:
            self.next_id += 1
            ident = self.next_id
            if answer:
                self.waiting[ident] = [threading.Event(), None]
            self.ws.send(json.dumps({"id": ident, "method": method, "params": params or {}}))
        return ident

    def call(self, method: str, params: dict | None = None, timeout: float = CALL_TIMEOUT_S) -> dict:
        if self.closed.is_set():
            raise DevToolsError("the tab is closed")
        ident = self.send(method, params, answer=True)
        done, _ = self.waiting[ident]
        if not done.wait(timeout):
            self.waiting.pop(ident, None)
            raise DevToolsError(f"the browser didn't answer {method} in {timeout:.0f}s")
        reply = self.waiting.pop(ident)[1] or {"error": {"message": "the tab closed"}}
        if "error" in reply:
            raise DevToolsError(str((reply["error"] or {}).get("message") or reply["error"]))
        return reply.get("result") or {}

    def read(self) -> None:
        try:
            for raw in self.ws:
                message = json.loads(raw)
                if "id" in message:
                    slot = self.waiting.get(message["id"])
                    if slot:
                        slot[1] = message
                        slot[0].set()
                elif "method" in message:
                    try:
                        self.on_event(message)
                    except Exception:  # noqa: BLE001 - one odd event doesn't stop the watch
                        pass
        except Exception:  # noqa: BLE001 - the browser or the tab went away
            pass
        finally:
            self.closed.set()
            for slot in list(self.waiting.values()):
                slot[0].set()

    def close(self) -> None:
        try:
            self.ws.close()
        except Exception:  # noqa: BLE001 - closing is best effort
            pass


def _text(value: Any, limit: int = MAX_MESSAGE) -> str:
    text = str(value)
    return text if len(text) <= limit else text[:limit] + f"… ({len(text) - limit} more characters)"


def remote_value(value: dict) -> str:
    """A console argument or an evaluated result (a DevTools RemoteObject) as text."""
    if "value" in value:
        inner = value["value"]
        return inner if isinstance(inner, str) else json.dumps(inner, ensure_ascii=False, default=str)
    if value.get("unserializableValue"):
        return str(value["unserializableValue"])
    if value.get("type") == "undefined":
        return "undefined"
    return str(value.get("description") or value.get("className") or value.get("type") or "")


def _where(url: str, line: Any) -> str:
    if not url:
        return ""
    return f" ({url}:{int(line) + 1})" if isinstance(line, int) else f" ({url})"


class Tab:
    """One tab's console and requests, as DevTools reports them."""

    def __init__(self, target_id: str) -> None:
        self.id = target_id
        self.url = ""
        self.since = time.time()
        self.lock = threading.Lock()
        #-- each entry: (level, text); a navigation is a "page" entry, so what came before is told apart
        self.console: deque = deque(maxlen=KEEP_CONSOLE)
        #-- False while the page shown was loaded before the watch began: its load isn't in here
        self.navigated = False
        self.requests: dict[str, dict] = {}
        self.order: deque = deque(maxlen=KEEP_REQUESTS)
        self.next_request = 0
        self.connection: Connection | None = None

    def add_console(self, level: str, text: str) -> None:
        with self.lock:
            self.console.append((level, _text(text)))

    def on_event(self, message: dict) -> None:
        method, params = message.get("method", ""), message.get("params") or {}
        if method == "Runtime.consoleAPICalled":
            kind = str(params.get("type") or "log")
            level = {"warning": "warning", "error": "error", "assert": "error", "debug": "debug", "info": "info"}.get(kind, "log")
            text = " ".join(remote_value(arg) for arg in params.get("args") or [])
            frame = ((params.get("stackTrace") or {}).get("callFrames") or [{}])[0]
            self.add_console(level, text + _where(str(frame.get("url") or ""), frame.get("lineNumber")))
        elif method == "Runtime.exceptionThrown":
            details = params.get("exceptionDetails") or {}
            exception = details.get("exception") or {}
            text = str(exception.get("description") or details.get("text") or "an exception")
            self.add_console("error", f"Uncaught {text}" + _where(str(details.get("url") or ""), details.get("lineNumber")))
        elif method == "Log.entryAdded":
            entry = params.get("entry") or {}
            #-- a failed request shows in the network list already; the browser's other messages (CSP, deprecations) here
            if entry.get("source") == "network":
                return
            level = {"error": "error", "warning": "warning", "verbose": "debug"}.get(str(entry.get("level")), "info")
            self.add_console(level, str(entry.get("text") or "") + _where(str(entry.get("url") or ""), entry.get("lineNumber")))
        elif method == "Page.frameNavigated":
            frame = params.get("frame") or {}
            if not frame.get("parentId"):
                self.url = str(frame.get("url") or "")
                self.navigated = True
                self.add_console("page", f"── navigated to {self.url} ──")
        elif method.startswith("Network."):
            self.on_network(method, params)

    def on_network(self, method: str, params: dict) -> None:
        request_id = str(params.get("requestId") or "")
        with self.lock:
            entry = self.requests.get(request_id)
            if method == "Network.requestWillBeSent":
                request = params.get("request") or {}
                if entry and params.get("redirectResponse"):
                    #-- a redirect keeps its request id: the request before it ends with the redirect's status, under a key of its own
                    redirected = f"{request_id}:{entry['n']}"
                    entry.update(status=(params.get("redirectResponse") or {}).get("status"), done=True, request_id=redirected)
                    self.requests[redirected] = self.requests.pop(request_id)
                    self.order[self.order.index(request_id)] = redirected
                if len(self.order) == self.order.maxlen:
                    self.requests.pop(self.order[0], None)
                self.next_request += 1
                self.requests[request_id] = {
                    "n": self.next_request, "request_id": request_id, "method": str(request.get("method") or "GET"),
                    "url": str(request.get("url") or ""), "type": str(params.get("type") or ""), "started": float(params.get("timestamp") or 0),
                    "post": request.get("postData"), "has_post": bool(request.get("hasPostData")), "status": None, "done": False,
                }
                self.order.append(request_id)
            elif not entry:
                return
            elif method == "Network.responseReceived":
                response = params.get("response") or {}
                entry.update(status=response.get("status"), status_text=str(response.get("statusText") or ""), mime=str(response.get("mimeType") or ""))
            elif method == "Network.loadingFinished":
                entry.update(done=True, ended=float(params.get("timestamp") or 0), size=params.get("encodedDataLength"))
            elif method == "Network.loadingFailed":
                entry.update(done=True, ended=float(params.get("timestamp") or 0), error=str(params.get("errorText") or "failed"),
                             blocked=params.get("blockedReason") or (params.get("corsErrorStatus") or {}).get("corsError"), canceled=bool(params.get("canceled")))

    def find_request(self, number: int) -> dict | None:
        with self.lock:
            return next((entry for entry in self.requests.values() if entry["n"] == number), None)


def failed(entry: dict) -> bool:
    return bool(entry.get("error")) and not entry.get("canceled") or (isinstance(entry.get("status"), int) and entry["status"] >= 400)


def request_line(entry: dict) -> str:
    status = entry.get("error") or (f"{entry['status']} {entry.get('status_text') or ''}".strip() if entry.get("status") else "pending")
    if entry.get("blocked"):
        status += f" ({entry['blocked']})"
    took = f", {round((entry['ended'] - entry['started']) * 1000)} ms" if entry.get("ended") and entry.get("started") else ""
    kind = entry.get("type") or ""
    return f"#{entry['n']} {entry['method']} {status} {_text(entry['url'], 300)}" + (f" [{kind}{took}]" if kind or took else "")


class Watcher:
    """Watches the agent's browser from the moment it opens, every tab, until it closes; opens again with the next one."""

    def __init__(self, port_of: Callable[[], int | None] = debugging_port) -> None:
        self.port_of = port_of
        self.port: int | None = None
        self.browser: Connection | None = None
        self.tabs: dict[str, Tab] = {}
        self.lock = threading.Lock()
        self.started = False

    def start(self) -> None:
        with self.lock:
            if self.started:
                return
            self.started = True
        threading.Thread(target=self.loop, name="devtools-watcher", daemon=True).start()

    def loop(self) -> None:
        while True:
            try:
                self.check()
            except Exception:  # noqa: BLE001 - the browser is opening or closing: tried again shortly
                self.forget()
            time.sleep(POLL_S)

    def check(self) -> None:
        if self.browser and not self.browser.closed.is_set():
            return
        self.forget()
        port = self.port_of()
        if not port:
            return
        with urllib.request.urlopen(f"http://127.0.0.1:{port}/json/version", timeout=5) as response:
            browser_url = json.load(response)["webSocketDebuggerUrl"]
        self.port = port
        self.browser = Connection(browser_url, self.on_browser)
        self.browser.send("Target.setDiscoverTargets", {"discover": True})

    def forget(self) -> None:
        with self.lock:
            tabs, self.tabs = list(self.tabs.values()), {}
            browser, self.browser, self.port = self.browser, None, None
        for tab in tabs:
            if tab.connection:
                tab.connection.close()
        if browser:
            browser.close()

    def on_browser(self, message: dict) -> None:
        method, params = message.get("method"), message.get("params") or {}
        info = params.get("targetInfo") or {}
        target_id = str(info.get("targetId") or params.get("targetId") or "")
        if method == "Target.targetCreated" and info.get("type") == "page" and not str(info.get("url", "")).startswith("devtools://"):
            #-- attached off the browser's reader, which must keep reading meanwhile
            threading.Thread(target=self.attach, args=(target_id,), daemon=True).start()
        elif method == "Target.targetDestroyed":
            with self.lock:
                tab = self.tabs.pop(target_id, None)
            if tab and tab.connection:
                tab.connection.close()

    def attach(self, target_id: str) -> None:
        with self.lock:
            if target_id in self.tabs or not self.port:
                return
            tab = self.tabs[target_id] = Tab(target_id)
            port = self.port
        try:
            connection = Connection(f"ws://127.0.0.1:{port}/devtools/page/{target_id}", tab.on_event)
            #-- Log.enable also hands over the browser's messages from before; the tab is used only once all are on
            for method in ("Page.enable", "Runtime.enable", "Log.enable", "Network.enable"):
                connection.call(method)
            tab.connection = connection
        except Exception:  # noqa: BLE001 - the tab closed as it opened
            with self.lock:
                self.tabs.pop(target_id, None)

    def current(self) -> Tab:
        """The tab the agent is on: the most recently used page the browser lists."""
        if not self.port or not self.browser or self.browser.closed.is_set():
            raise DevToolsError("the browser isn't open: open a page with the browser tool first")
        with urllib.request.urlopen(f"http://127.0.0.1:{self.port}/json/list", timeout=5) as response:
            targets = json.load(response)
        for target in targets:
            if target.get("type") == "page" and not str(target.get("url", "")).startswith("devtools://"):
                target_id = str(target.get("id"))
                if target_id not in self.tabs:
                    self.attach(target_id)
                #-- another thread may be attaching to it still
                deadline = time.time() + CALL_TIMEOUT_S
                while (tab := self.tabs.get(target_id)) and not tab.connection and time.time() < deadline:
                    time.sleep(0.05)
                if not tab or not tab.connection:
                    raise DevToolsError("couldn't attach to the current tab")
                if not tab.url:
                    tab.url = str(target.get("url") or "")
                return tab
        raise DevToolsError("the browser has no open page")


_watcher = Watcher()


def watch() -> Watcher:
    """The agent's watcher, started once: from the first run that has the browser."""
    _watcher.start()
    return _watcher


def _limit(args: dict) -> int:
    return max(1, min(int(args.get("limit") or DEFAULT_LIMIT), MAX_LIMIT))


def _header(tab: Tab) -> str:
    header = f"Tab: {tab.url or '(blank)'} — watched since {time.strftime('%H:%M:%S', time.localtime(tab.since))}"
    return header if tab.navigated else f"{header} (after this page loaded: reload it to see its load)"


def console(watcher: Watcher, args: dict) -> str:
    tab = watcher.current()
    level = str(args.get("level") or "all").lower()
    worst = LEVELS.get(level, 9)
    contains = str(args.get("contains") or "").lower()
    with tab.lock:
        entries = list(tab.console)
    shown = [(kind, text) for kind, text in entries
             if (kind == "page" or LEVELS.get(kind, 2) <= worst) and (kind == "page" or not contains or contains in text.lower())]
    #-- navigation lines with nothing after them are left out
    shown = [entry for index, entry in enumerate(shown) if entry[0] != "page" or (index + 1 < len(shown) and shown[index + 1][0] != "page")]
    shown = shown[-_limit(args):]
    if not any(kind != "page" for kind, _ in shown):
        return f"{_header(tab)}\nNo console messages" + (f" at level {level} or worse" if level != "all" else "") + (f" containing {contains!r}" if contains else "") + "."
    return "\n".join([_header(tab), *(text if kind == "page" else f"[{kind}] {text}" for kind, text in shown)])


def network(watcher: Watcher, args: dict) -> str:
    tab = watcher.current()
    contains = str(args.get("contains") or "").lower()
    only_failed = bool(args.get("failed_only"))
    with tab.lock:
        entries = sorted(tab.requests.values(), key=lambda entry: entry["n"])
    shown = [entry for entry in entries if (not only_failed or failed(entry)) and (not contains or contains in entry["url"].lower())]
    shown = shown[-_limit(args):]
    if not shown:
        return f"{_header(tab)}\nNo " + ("failed " if only_failed else "") + "requests" + (f" with {contains!r} in the address" if contains else "") + "."
    return "\n".join([_header(tab), *map(request_line, shown), "Read a request's bodies with browser_network_body and its #number."])


def network_body(watcher: Watcher, args: dict) -> str:
    from .inner import masked

    tab = watcher.current()
    entry = tab.find_request(int(args["number"]))
    if not entry:
        return f"No request #{args['number']} in this tab: list them with browser_network."
    parts = [request_line(entry)]
    post = entry.get("post")
    if post is None and entry.get("has_post"):
        try:
            post = tab.connection.call("Network.getRequestPostData", {"requestId": entry["request_id"]}).get("postData")
        except DevToolsError:
            post = None
    if post:
        parts.append(f"Request body:\n{_text(post, MAX_BODY)}")
    if entry.get("error") and not entry.get("status"):
        parts.append("No response: the request failed.")
    elif not entry.get("done"):
        parts.append("No response body yet: the request is still loading.")
    else:
        try:
            body = tab.connection.call("Network.getResponseBody", {"requestId": entry["request_id"]})
            text = body.get("body") or ""
            if body.get("base64Encoded"):
                parts.append(f"Response body: binary ({entry.get('mime') or 'unknown type'}, {len(text) * 3 // 4} bytes)")
            else:
                parts.append(f"Response body ({entry.get('mime') or 'unknown type'}):\n{_text(text, MAX_BODY) or '(empty)'}")
        except DevToolsError as error:
            parts.append(f"The browser no longer has the response body ({error}): reload the page and read it again.")
    #-- tokens in a body (a session's, an API's) never go into what the run records
    return masked("\n".join(parts), [])


def evaluate(watcher: Watcher, args: dict) -> str:
    tab = watcher.current()
    result = tab.connection.call("Runtime.evaluate", {
        "expression": str(args["expression"]), "returnByValue": True, "awaitPromise": True, "userGesture": True,
        "replMode": True, "timeout": CALL_TIMEOUT_S * 1000 - 1000,
    })
    if result.get("exceptionDetails"):
        details = result["exceptionDetails"]
        return f"Error: {(details.get('exception') or {}).get('description') or details.get('text') or 'the expression threw'}"
    return _text(remote_value(result.get("result") or {}), MAX_RESULT)


def helpers() -> list:
    """The four tools, for a run with the browser."""
    from .inner import Helper

    watcher = watch()
    return [
        Helper("browser_console",
               "The browser's console for the current tab, like DevTools: console messages, uncaught errors and the browser's own warnings, "
               "oldest first, with the page's navigations marked. Check it when a page misbehaves and before calling UI work done.",
               {}, lambda args: console(watcher, args),
               optional={"level": (str, "error, warning, info or all (default): this level and worse"),
                         "contains": (str, "only messages containing this text"),
                         "limit": (int, f"the latest this many (default {DEFAULT_LIMIT})")}),
        Helper("browser_network",
               "The current tab's network requests, like DevTools' Network panel: #number, method, status or error, address, type and time, "
               "oldest first.",
               {}, lambda args: network(watcher, args),
               optional={"failed_only": (bool, "only failed requests (an error, or status 400 and up)"),
                         "contains": (str, "only requests with this text in the address"),
                         "limit": (int, f"the latest this many (default {DEFAULT_LIMIT})")}),
        Helper("browser_network_body",
               "One request's bodies from browser_network: what was sent and what came back.",
               {"number": (int, "the request's #number in browser_network")}, lambda args: network_body(watcher, args)),
        Helper("browser_eval",
               "Runs a JavaScript expression in the current tab, like DevTools' console, and returns its value (a promise is awaited). "
               "For looking into the page (state, storage, the DOM); act on the page with the browser tool.",
               {"expression": (str, "the JavaScript to run")}, lambda args: evaluate(watcher, args)),
    ]
