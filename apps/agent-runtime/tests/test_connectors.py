import os
import re
import stat
import tempfile
import threading
import time
import unittest

from agent_runtime.connectors import Connectors, Tool, error_category, server_name, within
from agent_runtime.inner import describe_input

NOTES = [Tool("whoami", True), Tool("list_notes", True), Tool("add_note", False, True)]


class FakePlatform:
    def __init__(self, connectors: list[dict]) -> None:
        self.connectors = connectors
        self.calls: list[tuple] = []

    def call(self, method: str, path: str, body=None):
        self.calls.append((method, path, body))
        if path == "/agent-runtime/connectors":
            return {"connectors": self.connectors}
        return {"ok": True}


def card(id: str, name: str, access: str, url: str | None = "https://mcp.example.com/mcp", auth: str = "PER_AGENT", **extra) -> dict:
    details = {"url": url} if url else {"workspace": "https://x.slack.com"}
    return {"id": id, "ref": f"ref-{id}", "name": name, "kind": "MCP" if url else "SLACK", "access": access, "auth": auth, "details": details, "projects": [], **extra}


def opener(envelope, context):
    #-- the tests pass plaintext as the "envelope"; check the contexts are the TypeScript ones
    assert re.match(r"^t1/(connector/ref-\w+/(details|secret)|project/p\w*/(connector/ref-\w+|channel/[A-Z_]+))$", context), context
    return envelope


class ConnectorsTest(unittest.TestCase):
    def setUp(self) -> None:
        self.dir = tempfile.TemporaryDirectory()
        self.listed: list[dict] = []
        self.addCleanup(self.dir.cleanup)

    def make(self, cards: list[dict], fail: bool = False) -> tuple[Connectors, FakePlatform]:
        def lister(config: dict):
            self.listed.append(config)
            if fail or config.get("headers", {}).get("Authorization") == "Bearer bad":
                raise RuntimeError("Server returned an error response")
            return list(NOTES)

        connectors = Connectors(self.dir.name, lambda _: None, lister=lister, caller=lambda config, tool, arguments=None: f"called {tool} {arguments or {}}")
        platform = FakePlatform(cards)
        connectors.sync(platform, opener, "t1", "v1")
        return connectors, platform

    def test_server_names_are_alphanumeric_and_unique(self) -> None:
        self.assertEqual(server_name("Jira Cloud!", set()), "jiracloud")
        self.assertEqual(server_name("jira", {"jira"}), "jira2")
        self.assertEqual(server_name("…", set()), "connector")

    def test_nothing_loads_until_the_agent_connects_with_its_own_credential(self) -> None:
        connectors, platform = self.make([card("c1", "Jira", "READ_WRITE")])
        self.assertEqual(connectors.mcp_config(), {})
        self.assertEqual(self.listed, [])
        self.assertIn("not connected", connectors.describe())

        answer = connectors.connect(platform, "jira", "tok-1", None)
        self.assertIn("Connected to Jira", answer)
        self.assertIn("Check call whoami returned:\ncalled whoami {}", answer)
        self.assertIn("load from your next piece of work", answer)
        self.assertEqual(connectors.mcp_config(), {"jira": {"url": "https://mcp.example.com/mcp", "transport": "http", "headers": {"Authorization": "Bearer tok-1"}}})
        self.assertIn(("PUT", "/agent-runtime/connections/c1", {"status": "CONNECTED"}), platform.calls)
        #-- kept in the agent's own secret store, readable by it alone
        self.assertEqual(stat.S_IMODE(os.stat(connectors.store_path).st_mode), 0o600)
        self.assertIn("jira (mcp, read and write): connected", connectors.describe().lower())

    def test_a_credential_from_the_secret_store_by_name(self) -> None:
        connectors, platform = self.make([card("c1", "Jira", "READ_WRITE")])
        os.makedirs(os.path.join(self.dir.name, "secrets"), exist_ok=True)
        with open(os.path.join(self.dir.name, "secrets", "jira-token"), "w") as handle:
            handle.write("tok-from-store\n")
        self.assertIn("Connected to Jira", connectors.connect(platform, "jira", "secret:jira-token", None))
        self.assertEqual(connectors.mcp_config()["jira"]["headers"], {"Authorization": "Bearer tok-from-store"})
        self.assertIn("no secret", connectors.connect(platform, "jira", "secret:../../etc/passwd", None).lower())

    def test_a_refused_credential_is_reported_as_a_category_and_not_kept(self) -> None:
        connectors, platform = self.make([card("c1", "Jira", "READ")])
        answer = connectors.connect(platform, "Jira", "bad", None)
        self.assertIn("refused", answer)
        self.assertIn(("PUT", "/agent-runtime/connections/c1", {"status": "FAILED", "error": "refused"}), platform.calls)
        self.assertFalse(os.path.exists(connectors.store_path))
        self.assertEqual(connectors.mcp_config(), {})

    def test_only_offered_connectors_can_be_connected(self) -> None:
        connectors, platform = self.make([card("c1", "Jira", "READ")])
        self.assertIn("No connector \"github\" is offered to you", connectors.connect(platform, "github", "tok", None))

    def test_the_check_call_is_one_the_agents_access_allows(self) -> None:
        connectors, platform = self.make([card("c1", "Jira", "READ")])
        answer = connectors.connect(platform, "jira", "a", None, "list_notes", {"project": "CHK"})
        self.assertIn('Check call list_notes {"project": "CHK"} returned:\ncalled list_notes {\'project\': \'CHK\'}', answer)
        self.assertIn("add_note isn't one of your tools", connectors.connect(platform, "jira", "a", None, "add_note", {"text": "x"}))

    def test_connecting_again_in_a_run_that_has_it_says_so(self) -> None:
        connectors, platform = self.make([card("c1", "Jira", "READ_WRITE")])
        connectors.connect(platform, "jira", "a", None)
        answer = connectors.connect(platform, "jira", None, None, loaded=["jira", "other"])
        self.assertIn("Already connected to Jira", answer)
        self.assertIn("jira_add_note", answer)

    def test_the_agent_hears_what_the_server_said_without_its_token(self) -> None:
        connectors, platform = self.make([card("c1", "Slack", "READ_WRITE")])
        error = RuntimeError("Server returned an error response")
        error.__cause__ = ValueError("401 invalid_token for xoxp-secret-123")
        connectors.lister = lambda config: (_ for _ in ()).throw(error)
        answer = connectors.connect(platform, "slack", "xoxp-secret-123", None)
        self.assertIn("The server said: Server returned an error response | 401 invalid_token for [secret]", answer)
        self.assertNotIn("xoxp-secret-123", answer)
        self.assertIn("try again with that change", answer)
        #-- the platform still gets only the category
        self.assertIn(("PUT", "/agent-runtime/connections/c1", {"status": "FAILED", "error": "auth"}), platform.calls)

    def test_a_custom_header_carries_the_raw_credential(self) -> None:
        connectors, platform = self.make([card("c1", "Notion", "READ_WRITE")])
        connectors.connect(platform, "notion", "k-123", "X-API-Key")
        self.assertEqual(connectors.mcp_config()["notion"]["headers"], {"X-API-Key": "k-123"})

    def test_a_token_copied_with_spaces_around_it_still_goes_as_bearer(self) -> None:
        for given, sent in (("  xoxp-1-abc\n", "Bearer xoxp-1-abc"), ("token: xoxp-1-abc", "Bearer xoxp-1-abc"), ("Bearer xoxp-1-abc", "Bearer xoxp-1-abc"), ("bearer  xoxp-1-abc", "bearer  xoxp-1-abc")):
            connectors, platform = self.make([card("c1", "Slack", "READ_WRITE")])
            connectors.connect(platform, "slack", given, None)
            self.assertEqual(connectors.mcp_config()["slack"]["headers"], {"Authorization": sent}, given)

    def test_a_shared_credential_connects_without_sign_up(self) -> None:
        connectors, platform = self.make([card("c1", "Wiki", "READ", auth="SHARED", secret={"credential": "SHARED-TOKEN"})])
        self.assertEqual(connectors.mcp_config()["wiki"]["headers"], {"Authorization": "Bearer SHARED-TOKEN"})
        self.assertIn(("PUT", "/agent-runtime/connections/c1", {"status": "CONNECTED"}), platform.calls)

    def test_read_only_keeps_only_the_tools_marked_read_only(self) -> None:
        connectors, platform = self.make([card("c1", "Jira", "READ"), card("c2", "Notes", "READ_WRITE")])
        connectors.connect(platform, "jira", "a", None)
        #-- one server: OpenHands doesn't prefix its tools
        allow = connectors.allowed_tools(["jira"])
        regex = re.compile("^(?:hand_in|" + "|".join(allow) + ")$")
        self.assertTrue(regex.match("list_notes") and regex.match("whoami") and regex.match("hand_in"))
        self.assertFalse(regex.match("add_note"))
        self.assertFalse(regex.match("jira_add_note") or regex.match("notes_add_note"))

        connectors.connect(platform, "notes", "b", None)
        allow = connectors.allowed_tools(["jira", "notes"])
        regex = re.compile("^(?:" + "|".join(allow) + ")$")
        self.assertTrue(regex.match("jira_list_notes") and regex.match("notes_add_note"))
        #-- a tool the server adds later isn't marked read-only: filtered too
        self.assertFalse(regex.match("jira_add_note") or regex.match("jira_delete_all") or regex.match("add_note"))

    def test_all_read_write_needs_no_filter(self) -> None:
        connectors, platform = self.make([card("c1", "Notes", "READ_WRITE")])
        connectors.connect(platform, "notes", "b", None)
        self.assertIsNone(connectors.allowed_tools(["notes"]))

    def test_use_is_reported_for_the_connector_whose_tools_were_called(self) -> None:
        connectors, platform = self.make([card("c1", "Jira", "READ"), card("c2", "Notes", "READ_WRITE")])
        connectors.connect(platform, "jira", "a", None)
        connectors.connect(platform, "notes", "b", None)
        platform.calls.clear()
        connectors.report_use(platform, [{"tool": "notes_add_note"}, {"tool": "terminal"}], ["jira", "notes"])
        self.assertEqual(platform.calls, [("PUT", "/agent-runtime/connections/c2", {"status": "CONNECTED", "used": True})])
        #-- one server, unprefixed: matched by its tool names
        platform.calls.clear()
        connectors.used.clear()
        connectors.report_use(platform, [{"tool": "list_notes"}], ["jira"])
        self.assertEqual(platform.calls, [("PUT", "/agent-runtime/connections/c1", {"status": "CONNECTED", "used": True})])

    def test_a_connector_taken_away_leaves_the_runs(self) -> None:
        connectors, platform = self.make([card("c1", "Jira", "READ_WRITE")])
        connectors.connect(platform, "jira", "a", None)
        platform.connectors = []
        connectors.sync(platform, opener, "t1", "v2")
        self.assertEqual(connectors.mcp_config(), {})
        self.assertEqual(connectors.describe(), "")

    def test_project_settings_are_opened_under_their_context(self) -> None:
        cards = [
            card("c1", "Jira", "READ", projects=[{"projectId": "p1", "settings": {"notes": "project CHK"}}]),
            card("c2", "Slack", "READ_WRITE", url=None, projects=[{"projectId": "p2", "settings": {"channel": "#shop"}, "legacyChannel": True}]),
        ]
        connectors, _ = self.make(cards)
        self.assertIn("on project p1: {\"notes\": \"project CHK\"}", connectors.describe())
        self.assertIn("#shop", connectors.describe())
        self.assertNotIn("#shop", connectors.describe("p1"))

    def test_a_server_that_fails_stays_out_of_runs(self) -> None:
        connectors, platform = self.make([card("c1", "Wiki", "READ", auth="SHARED", secret={"credential": "S"})], fail=True)
        self.assertEqual(connectors.mcp_config(), {})
        self.assertIn("connection failing (refused)", connectors.describe())

    def test_a_server_the_agent_installed_is_connected_by_its_command(self) -> None:
        connectors, platform = self.make([card("c1", "Linear", "READ_WRITE", url=None, kind="MCP")])
        answer = connectors.connect(platform, "linear", command="npx -y @acme/linear-mcp --read-only", env={"LINEAR_TOKEN": "lin-1"})
        self.assertIn("Connected to Linear", answer)
        config = {"command": "npx", "args": ["-y", "@acme/linear-mcp", "--read-only"], "env": {"LINEAR_TOKEN": "lin-1"}, "transport": "stdio"}
        self.assertEqual(self.listed[-1], config)
        self.assertEqual(connectors.mcp_config(), {"linear": config})

    def test_a_connector_without_a_url_needs_the_agents_own_setup(self) -> None:
        connectors, platform = self.make([card("c1", "Linear", "READ", url=None, kind="MCP", details={"notes": "npx -y @acme/linear-mcp"})])
        self.assertIn("company notes: npx -y @acme/linear-mcp", connectors.describe())
        self.assertIn("set it up yourself", connectors.describe())
        self.assertIn("Install its MCP server", connectors.connect(platform, "linear"))
        #-- or a URL the agent found and uses
        self.assertIn("Connected to Linear", connectors.connect(platform, "linear", "tok", url="https://mcp.linear.example/mcp"))
        self.assertEqual(connectors.mcp_config()["linear"]["url"], "https://mcp.linear.example/mcp")

    def test_the_shared_credential_is_never_copied_into_the_agents_store(self) -> None:
        connectors, platform = self.make([card("c1", "Wiki", "READ", auth="SHARED", secret={"credential": "SHARED-TOKEN"})])
        self.assertIn("Connected to Wiki", connectors.connect(platform, "wiki"))
        with open(connectors.store_path, encoding="utf-8") as file:
            self.assertNotIn("SHARED-TOKEN", file.read())
        self.assertEqual(connectors.mcp_config()["wiki"]["headers"], {"Authorization": "Bearer SHARED-TOKEN"})

    def test_credentials_are_never_recorded(self) -> None:
        recorded = describe_input({"connector": "jira", "credential": "tok-123", "header": "X-API-Key", "env": {"LINEAR_TOKEN": "lin-9"}})
        self.assertNotIn("tok-123", recorded)
        self.assertNotIn("lin-9", recorded)
        self.assertIn("jira", recorded)

    def test_error_categories(self) -> None:
        self.assertEqual(error_category(RuntimeError("HTTP 401 Unauthorized")), "auth")
        self.assertEqual(error_category(RuntimeError("MCP Connection Failure")), "unreachable")
        self.assertEqual(error_category(TimeoutError("timed out")), "timeout")


class SharedEnvTest(unittest.TestCase):
    def test_a_server_the_agent_runs_gets_the_shared_credential_in_its_variable(self) -> None:
        from agent_runtime.connectors import SHARED, Connectors, Offered

        connectors = Connectors.__new__(Connectors)
        notion = Offered(id="n", ref="r", name="Notion", kind="NOTION", access="READ_WRITE", auth=SHARED, details={}, shared="ntn_company", projects=[], connection=None, secret_env="NOTION_TOKEN")
        config = connectors.server_config(notion, {"command": ["npx", "-y", "@notionhq/notion-mcp-server"]})
        self.assertEqual(config and config["env"], {"NOTION_TOKEN": "ntn_company"})
        #-- one the agent gave itself stays
        config = connectors.server_config(notion, {"command": ["npx", "x"], "env": {"NOTION_TOKEN": "ntn_own"}})
        self.assertEqual(config and config["env"], {"NOTION_TOKEN": "ntn_own"})


class WithinTest(unittest.TestCase):
    def test_answer_and_error_pass_through(self) -> None:
        self.assertEqual(within(5, lambda: 42), 42)
        with self.assertRaisesRegex(ValueError, "refused"):
            within(5, lambda: (_ for _ in ()).throw(ValueError("refused")))

    def test_a_server_that_never_answers_times_out(self) -> None:
        release = threading.Event()
        started = time.monotonic()
        try:
            with self.assertRaises(TimeoutError) as raised:
                within(0.2, release.wait)
        finally:
            release.set()
        self.assertLess(time.monotonic() - started, 2)
        self.assertEqual(error_category(raised.exception), "timeout")


if __name__ == "__main__":
    unittest.main()

