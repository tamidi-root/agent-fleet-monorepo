import json
import tempfile
import threading
import time
import unittest
import urllib.error
import urllib.parse
import urllib.request
from unittest import mock

from agent_runtime import lark
from agent_runtime.connectors import SHARED, Connectors, Offered


def lark_connector() -> Offered:
    return Offered(id="lk", ref="r", name="Lark Bruco", kind="LARK", access="READ_WRITE", auth=SHARED,
                   details={"larkDomain": "https://open.larksuite.com", "appId": "cli_x"}, shared="app-secret", projects=[], connection=None, secret_env="APP_SECRET")


class SignInTest(unittest.TestCase):
    def setUp(self) -> None:
        #-- a free port, not the real 3000
        patcher = mock.patch.object(lark, "CALLBACK_PORT", 0)
        patcher.start()
        self.addCleanup(patcher.stop)

    def get(self, sign_in: lark.SignIn, query: dict) -> tuple[int, str]:
        port = sign_in.server.server_address[1]
        try:
            with urllib.request.urlopen(f"http://127.0.0.1:{port}/callback?{urllib.parse.urlencode(query)}", timeout=5) as response:
                return response.status, response.read().decode()
        except urllib.error.HTTPError as error:
            return error.code, error.read().decode()

    def test_the_sign_in_is_kept_and_nothing_lingers(self) -> None:
        kept: list[dict] = []
        sent: list[dict] = []

        def token_endpoint(url, body, timeout=20):
            sent.append(body)
            return {"access_token": "u-access", "expires_in": 7200, "refresh_token": "r-1", "refresh_token_expires_in": 2592000}

        sign_in = lark.SignIn("https://open.larksuite.com/", "cli_x", "app-secret", kept.append, lambda _: None)
        query = urllib.parse.parse_qs(urllib.parse.urlparse(sign_in.url).query)
        self.assertEqual(query["redirect_uri"], ["http://localhost:3000/callback"])
        self.assertEqual(query["code_challenge_method"], ["S256"])
        self.assertNotIn("app-secret", sign_in.url)
        self.assertNotIn("scope", query)
        scoped = lark.SignIn("https://open.larksuite.com/", "cli_x", "app-secret", kept.append, lambda _: None, scopes="offline_access, im:message")
        self.assertEqual(urllib.parse.parse_qs(urllib.parse.urlparse(scoped.url).query)["scope"], ["offline_access im:message"])

        sign_in.start()
        with mock.patch.object(lark, "_post_json", token_endpoint):
            self.assertEqual(self.get(sign_in, {"state": "not-it", "code": "c"})[0], 400)
            status, page = self.get(sign_in, {"state": sign_in.state, "code": "the-code"})
        self.assertEqual(status, 200)
        self.assertIn("Signed in", page)
        self.assertEqual(sent[0]["code_verifier"], sign_in.verifier)
        self.assertEqual(kept[0]["access"], "u-access")
        self.assertEqual(kept[0]["refresh"], "r-1")
        #-- the listener and its timer are gone
        deadline = time.time() + 5
        while (sign_in.server or any(thread.name == "lark-sign-in" and thread.is_alive() for thread in threading.enumerate())) and time.time() < deadline:
            time.sleep(0.05)
        self.assertIsNone(sign_in.server)
        self.assertIsNone(sign_in.timer)
        self.assertFalse(any(thread.name == "lark-sign-in" and thread.is_alive() for thread in threading.enumerate()))


class LarkTokenTest(unittest.TestCase):
    def setUp(self) -> None:
        self.dir = tempfile.TemporaryDirectory()
        self.addCleanup(self.dir.cleanup)
        self.connectors = Connectors(self.dir.name, lambda _: None)
        self.lark = lark_connector()
        self.connectors.offered = [self.lark]

    def test_lark_mcp_gets_a_fresh_token_and_never_its_own_login(self) -> None:
        self.connectors._keep(self.lark, {"command": ["npx", "-y", "@larksuiteoapi/lark-mcp", "mcp", "-a", "cli_x", "--oauth", "--token-mode", "user_access_token"]})
        self.connectors._keep_lark(self.lark, {"access": "old", "expiresAt": time.time() + 60, "refresh": "r-1"})
        with mock.patch.object(lark, "_post_json", lambda url, body, timeout=20: {"access_token": "new", "expires_in": 7200, "refresh_token": "r-2"}):
            config = self.connectors.server_config(self.lark)
        self.assertEqual(config["env"]["USER_ACCESS_TOKEN"], "new")
        self.assertEqual(config["env"]["APP_SECRET"], "app-secret")
        self.assertNotIn("--oauth", config["args"])
        #-- Lark's refresh token is used once: the new one is kept
        self.assertEqual(self.connectors._store()["lk"]["lark"]["refresh"], "r-2")

    def test_connecting_again_keeps_the_sign_in(self) -> None:
        self.connectors._keep_lark(self.lark, {"access": "a", "expiresAt": time.time() + 7200})
        self.connectors._keep(self.lark, {"command": ["npx", "lark-mcp"]})
        self.assertEqual(self.connectors._store()["lk"]["lark"]["access"], "a")
        self.assertEqual(self.connectors.lark_token(self.lark), "a")

    def test_the_link_asks_for_the_scopes_the_owner_listed(self) -> None:
        self.lark.details = {**self.lark.details, "scopes": "offline_access im:message im:message.send_as_user"}
        helper = next(item for item in self.connectors.lark_helper() if item.name == "lark_sign_in")
        with mock.patch.object(lark.SignIn, "start"):
            told = helper.run({})
            fewer = helper.run({"scopes": "im:message"})

        def scope(text: str) -> list[str]:
            url = next(word for word in text.split() if word.startswith("https://"))
            return urllib.parse.parse_qs(urllib.parse.urlparse(url).query)["scope"]

        self.assertEqual(scope(told), ["offline_access im:message im:message.send_as_user"])
        self.assertIn("http://localhost:3000/callback", told)
        self.assertEqual(scope(fewer), ["im:message"])

    def test_lark_post_sends_as_the_agent_in_a_chat_found_by_name(self) -> None:
        self.connectors._keep_lark(self.lark, {"access": "u-1", "expiresAt": time.time() + 7200})
        calls = []

        def api(domain, token, method, path, params=None, body=None, timeout=15):
            calls.append((token, method, path, params, body))
            if path == "/open-apis/im/v1/chats":
                return {"items": [{"chat_id": "oc_kmc", "name": "KMC_Tech"}, {"chat_id": "oc_x", "name": "Other"}], "has_more": False}
            return {"message_id": "om_new"}

        post = next(item for item in self.connectors.lark_helper() if item.name == "lark_post")
        with mock.patch.object(lark, "api", api):
            told = post.run({"chat": "kmc_tech", "text": "Hi, I'm Steve"})
            missing = post.run({"chat": "nowhere", "text": "hi"})
        self.assertIn("om_new", told)
        sent = calls[1]
        self.assertEqual((sent[0], sent[2], sent[3]["receive_id_type"], sent[4]["receive_id"]), ("u-1", "/open-apis/im/v1/messages", "chat_id", "oc_kmc"))
        self.assertIn("Not sent", missing)
        self.assertIn("KMC_Tech", missing)

    def test_the_tool_is_offered_only_with_the_company_app(self) -> None:
        self.assertEqual([helper.name for helper in self.connectors.lark_helper()], ["lark_post", "lark_sign_in"])
        self.lark.shared = None
        self.assertEqual(self.connectors.lark_helper(), [])


if __name__ == "__main__":
    unittest.main()
