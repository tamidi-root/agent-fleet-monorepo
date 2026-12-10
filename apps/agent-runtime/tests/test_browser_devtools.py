import http.server
import json
import os
import shutil
import socket
import subprocess
import tempfile
import threading
import time
import unittest
import urllib.request

from agent_runtime import devtools


def event(method: str, **params) -> dict:
    return {"method": method, "params": params}


class FakeWatcher:
    """A watcher whose current tab is given."""

    def __init__(self, tab: devtools.Tab) -> None:
        self.tab = tab

    def current(self) -> devtools.Tab:
        return self.tab


class ConsoleTest(unittest.TestCase):
    def setUp(self) -> None:
        self.tab = devtools.Tab("t1")
        self.tab.on_event(event("Page.frameNavigated", frame={"id": "f", "url": "http://app/one"}))
        self.tab.on_event(event("Runtime.consoleAPICalled", type="log", args=[{"type": "string", "value": "hello"}, {"type": "number", "value": 2}]))
        self.tab.on_event(event("Runtime.consoleAPICalled", type="warning", args=[{"type": "object", "value": {"a": 1}}],
                                stackTrace={"callFrames": [{"url": "http://app/main.js", "lineNumber": 9}]}))
        self.tab.on_event(event("Runtime.exceptionThrown", exceptionDetails={"text": "Uncaught", "exception": {"description": "TypeError: x is undefined"},
                                                                              "url": "http://app/main.js", "lineNumber": 41}))
        self.tab.on_event(event("Log.entryAdded", entry={"source": "network", "level": "error", "text": "Failed to load resource: 404"}))
        self.tab.on_event(event("Log.entryAdded", entry={"source": "security", "level": "error", "text": "Refused to load the script"}))
        #-- a child frame's navigation isn't the page's
        self.tab.on_event(event("Page.frameNavigated", frame={"id": "g", "parentId": "f", "url": "http://ads/"}))

    def test_everything_in_order_with_where_it_came_from(self) -> None:
        text = devtools.console(FakeWatcher(self.tab), {})
        lines = text.splitlines()
        self.assertTrue(lines[0].startswith("Tab: http://app/one"))
        self.assertNotIn("reload it", lines[0])
        self.assertEqual(lines[1:], [
            "── navigated to http://app/one ──",
            "[log] hello 2",
            '[warning] {"a": 1} (http://app/main.js:10)',
            "[error] Uncaught TypeError: x is undefined (http://app/main.js:42)",
            "[error] Refused to load the script",
        ])

    def test_errors_only_and_by_text(self) -> None:
        errors = devtools.console(FakeWatcher(self.tab), {"level": "error"}).splitlines()[1:]
        self.assertEqual(errors[0], "── navigated to http://app/one ──")
        self.assertEqual([line for line in errors if line.startswith("[")], ["[error] Uncaught TypeError: x is undefined (http://app/main.js:42)", "[error] Refused to load the script"])
        self.assertEqual(devtools.console(FakeWatcher(self.tab), {"contains": "HELLO"}).splitlines()[-1], "[log] hello 2")
        self.assertIn("No console messages containing 'nothing'", devtools.console(FakeWatcher(self.tab), {"contains": "nothing"}))

    def test_a_page_loaded_before_the_watch_says_so(self) -> None:
        tab = devtools.Tab("t2")
        tab.url = "http://app/"
        self.assertIn("reload it to see its load", devtools.console(FakeWatcher(tab), {}))


class NetworkTest(unittest.TestCase):
    def setUp(self) -> None:
        self.tab = devtools.Tab("t1")
        tab = self.tab
        tab.on_event(event("Network.requestWillBeSent", requestId="1", type="Document", timestamp=1.0, request={"method": "GET", "url": "http://app/"}))
        tab.on_event(event("Network.responseReceived", requestId="1", response={"status": 200, "statusText": "OK", "mimeType": "text/html"}))
        tab.on_event(event("Network.loadingFinished", requestId="1", timestamp=1.25, encodedDataLength=100))
        tab.on_event(event("Network.requestWillBeSent", requestId="2", type="Fetch", timestamp=2.0,
                           request={"method": "POST", "url": "http://app/api/save", "postData": '{"name":"x"}'}))
        tab.on_event(event("Network.responseReceived", requestId="2", response={"status": 500, "statusText": "Internal Server Error", "mimeType": "application/json"}))
        tab.on_event(event("Network.loadingFinished", requestId="2", timestamp=2.1))
        tab.on_event(event("Network.requestWillBeSent", requestId="3", type="Script", timestamp=3.0, request={"method": "GET", "url": "http://cdn/x.js"}))
        tab.on_event(event("Network.loadingFailed", requestId="3", timestamp=3.5, errorText="net::ERR_NAME_NOT_RESOLVED", corsErrorStatus=None))
        tab.on_event(event("Network.requestWillBeSent", requestId="4", type="Fetch", timestamp=4.0, request={"method": "GET", "url": "http://app/slow"}))
        tab.on_event(event("Network.loadingFailed", requestId="4", timestamp=4.5, errorText="net::ERR_ABORTED", canceled=True))

    def test_the_list_like_the_network_panel(self) -> None:
        lines = devtools.network(FakeWatcher(self.tab), {}).splitlines()
        self.assertEqual(lines[1:5], [
            "#1 GET 200 OK http://app/ [Document, 250 ms]",
            "#2 POST 500 Internal Server Error http://app/api/save [Fetch, 100 ms]",
            "#3 GET net::ERR_NAME_NOT_RESOLVED http://cdn/x.js [Script, 500 ms]",
            "#4 GET net::ERR_ABORTED http://app/slow [Fetch, 500 ms]",
        ])

    def test_failed_ones_leave_out_the_canceled(self) -> None:
        lines = devtools.network(FakeWatcher(self.tab), {"failed_only": True}).splitlines()[1:-1]
        self.assertEqual([line.split()[0] for line in lines], ["#2", "#3"])
        self.assertEqual(devtools.network(FakeWatcher(self.tab), {"contains": "api"}).splitlines()[1].split()[0], "#2")

    def test_a_redirect_is_two_requests(self) -> None:
        tab = devtools.Tab("t")
        tab.on_event(event("Network.requestWillBeSent", requestId="9", type="Document", timestamp=1.0, request={"method": "GET", "url": "http://app/old"}))
        tab.on_event(event("Network.requestWillBeSent", requestId="9", type="Document", timestamp=1.1, request={"method": "GET", "url": "http://app/new"},
                           redirectResponse={"status": 302}))
        tab.on_event(event("Network.responseReceived", requestId="9", response={"status": 200, "statusText": "OK"}))
        lines = devtools.network(FakeWatcher(tab), {}).splitlines()[1:-1]
        self.assertEqual([line.split(" [")[0] for line in lines], ["#1 GET 302 http://app/old", "#2 GET 200 OK http://app/new"])

    def test_old_requests_make_room(self) -> None:
        tab = devtools.Tab("t")
        for number in range(devtools.KEEP_REQUESTS + 5):
            tab.on_event(event("Network.requestWillBeSent", requestId=str(number), request={"url": f"http://app/{number}"}))
        self.assertEqual(len(tab.requests), devtools.KEEP_REQUESTS)
        self.assertIsNone(tab.find_request(5))
        self.assertIsNotNone(tab.find_request(6))


def free_port() -> int:
    with socket.socket() as sock:
        sock.bind(("127.0.0.1", 0))
        return sock.getsockname()[1]


PAGE = b"""<!doctype html><title>t</title><script>
console.log('ready', 3);
console.error('save failed');
fetch('/missing');
fetch('/api', {method: 'POST', body: JSON.stringify({q: 1})});
window.appState = {user: 'ann'};
setTimeout(() => { throw new Error('boom'); }, 0);
</script>"""


class Site(http.server.BaseHTTPRequestHandler):
    def do_GET(self) -> None:  # noqa: N802 - http.server's name
        if self.path == "/":
            self.reply(200, "text/html", PAGE)
        else:
            self.reply(404, "text/plain", b"not here")

    def do_POST(self) -> None:  # noqa: N802
        self.rfile.read(int(self.headers.get("Content-Length") or 0))
        self.reply(200, "application/json", json.dumps({"token": "xoxb-1234567890-abcdefghij", "ok": True}).encode())

    def reply(self, status: int, kind: str, body: bytes) -> None:
        self.send_response(status)
        self.send_header("Content-Type", kind)
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def log_message(self, *args) -> None:  # noqa: ARG002 - quiet
        pass


#-- the runtime image's browser (a desktop's Google Chrome may not load pages while a debugging port is open)
CHROME = shutil.which("chromium")


@unittest.skipUnless(CHROME, "no Chromium here: runs in the runtime image")
class RealBrowserTest(unittest.TestCase):
    """The watcher on a real headless Chrome: what the page logs, throws and requests, from its first load."""

    def setUp(self) -> None:
        self.site = http.server.ThreadingHTTPServer(("127.0.0.1", 0), Site)
        threading.Thread(target=self.site.serve_forever, daemon=True).start()
        self.profile = tempfile.mkdtemp()
        self.port = free_port()
        self.chrome = subprocess.Popen([CHROME, "--headless=new", "--no-sandbox", "--no-first-run", f"--user-data-dir={self.profile}",
                                        f"--remote-debugging-port={self.port}", "about:blank"], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
        self.watcher = devtools.Watcher(port_of=lambda: self.port)
        self.watcher.start()
        #-- through current(), as the agent's tools do: it attaches again to a tab whose first attach failed (a slow start)
        self.wait(lambda: self.watcher.current().connection, timeout=30)

    def tearDown(self) -> None:
        self.watcher.forget()
        self.chrome.kill()
        self.chrome.wait()
        self.site.shutdown()
        shutil.rmtree(self.profile, ignore_errors=True)

    def wait(self, condition, timeout: float = 15) -> None:
        deadline = time.time() + timeout
        while time.time() < deadline:
            try:
                if condition():
                    return
            except Exception:  # noqa: BLE001 - not ready yet
                pass
            time.sleep(0.2)
        self.fail("timed out")

    def test_console_network_bodies_and_eval(self) -> None:
        url = f"http://127.0.0.1:{self.site.server_address[1]}/"
        tab = self.watcher.current()
        #-- the agent's browser tool navigates; here DevTools does
        tab.connection.call("Page.navigate", {"url": url})
        self.wait(lambda: "boom" in devtools.console(self.watcher, {}) and "navigated to" in devtools.console(self.watcher, {})
                  and "#3" in devtools.network(self.watcher, {}))

        text = devtools.console(self.watcher, {})
        self.assertIn(f"── navigated to {url} ──", text)
        self.assertIn("[log] ready 3", text)
        self.assertIn("[error] save failed", text)
        self.assertIn("[error] Uncaught Error: boom", text)
        self.assertNotIn("reload it", text)

        failed = devtools.network(self.watcher, {"failed_only": True})
        self.assertIn("GET 404 Not Found " + url + "missing", failed)
        self.assertNotIn("/api", failed)

        listed = devtools.network(self.watcher, {"contains": "/api"}).splitlines()[1]
        number = int(listed.split()[0][1:])
        self.wait(lambda: "token" in devtools.network_body(self.watcher, {"number": number}))
        body = devtools.network_body(self.watcher, {"number": number})
        self.assertIn('Request body:\n{"q":1}', body)
        self.assertIn('"token": "[secret]"', body)
        self.assertNotIn("xoxb-", body)

        self.assertEqual(devtools.evaluate(self.watcher, {"expression": "window.appState.user"}), "ann")
        self.assertEqual(devtools.evaluate(self.watcher, {"expression": "await Promise.resolve({n: 2})"}), '{"n": 2}')
        self.assertTrue(devtools.evaluate(self.watcher, {"expression": "nope.x"}).startswith("Error: ReferenceError"))
        self.assertEqual(devtools.evaluate(self.watcher, {"expression": "undefined"}), "undefined")

    def test_a_closed_browser_says_so(self) -> None:
        self.chrome.kill()
        self.chrome.wait()
        self.port = free_port()
        self.wait(lambda: self.watcher.browser is None)
        with self.assertRaises(devtools.DevToolsError):
            self.watcher.current()


if __name__ == "__main__":
    unittest.main()
