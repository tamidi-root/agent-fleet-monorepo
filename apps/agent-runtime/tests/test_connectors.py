import os
import re
import stat
import tempfile
import unittest

from agent_runtime.connectors import Connectors, Tool, error_category, server_name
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
        self.assertIn("needs your own credential", connectors.connect(platform, "jira", "", None))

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

    def test_a_custom_header_carries_the_raw_credential(self) -> None:
        connectors, platform = self.make([card("c1", "Notion", "READ_WRITE")])
        connectors.connect(platform, "notion", "k-123", "X-API-Key")
        self.assertEqual(connectors.mcp_config()["notion"]["headers"], {"X-API-Key": "k-123"})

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

    def test_a_local_server_is_started_beside_the_agent_and_reached_on_localhost(self) -> None:
        started: list[tuple] = []
        git = {"id": "c9", "ref": "ref-c9", "name": "Git", "kind": "MCP", "access": "READ_WRITE", "auth": "PER_AGENT", "transport": "LOCAL",
               "details": {}, "projects": [], "image": {"image": "ghcr.io/tamidi/fleet-mcp-git", "digest": "", "port": 8800, "workspace": "READ_WRITE"}}
        connectors, platform = self.make([git])
        connectors.sidecar = lambda connector, credential: started.append((connector.id, credential)) or {"url": "http://127.0.0.1:8800/mcp", "started": len(started) == 1}
        #-- nothing starts until the agent connects (it needs no credential for this server)
        self.assertEqual(connectors.mcp_config(), {})
        self.assertEqual(started, [])
        self.assertIn("Connected to Git", connectors.connect(platform, "git", None, None))
        self.assertEqual(started[0], ("c9", None))
        self.assertEqual(connectors.mcp_config(), {"git": {"url": "http://127.0.0.1:8800/mcp", "transport": "http"}})

    def test_a_local_server_that_needs_a_credential_gets_the_agents(self) -> None:
        started: list[tuple] = []
        db = card("c8", "Db", "READ", url=None, transport="LOCAL", image={"image": "x", "digest": "", "port": 8800, "workspace": "NONE", "credentialEnv": "DB_URL"})
        connectors, platform = self.make([db])
        connectors.sidecar = lambda connector, credential: started.append(credential) or {"url": "http://127.0.0.1:8801/mcp", "started": True}
        self.assertIn("needs your own credential", connectors.connect(platform, "db", None, None))
        connectors.connect(platform, "db", "postgres://me", None)
        self.assertEqual(started[-1], "postgres://me")

    def test_a_sidecar_started_again_is_used_once_it_answers(self) -> None:
        import agent_runtime.connectors as module

        git = card("c9", "Git", "READ_WRITE", url=None, transport="LOCAL", image={"image": "x", "digest": "", "port": 8800, "workspace": "READ"})
        connectors, platform = self.make([git])
        connectors.sidecar = lambda connector, credential: {"url": "http://127.0.0.1:8800/mcp", "started": False}
        connectors.connect(platform, "git", None, None)
        #-- paused and resumed between two syncs: fleet-host stopped it, and starts it again for the next run
        attempts: list[int] = []

        def slow(config: dict):
            attempts.append(1)
            if len(attempts) < 3:
                raise RuntimeError("MCP Connection Failure")
            return list(NOTES)

        connectors.lister = slow
        connectors.sidecar = lambda connector, credential: {"url": "http://127.0.0.1:8800/mcp", "started": True}
        sleep, module.time.sleep = module.time.sleep, lambda seconds: None
        try:
            self.assertEqual(connectors.mcp_config(), {"git": {"url": "http://127.0.0.1:8800/mcp", "transport": "http"}})
        finally:
            module.time.sleep = sleep
        self.assertEqual(len(attempts), 3)

    def test_a_sidecar_that_fails_stays_out_of_runs(self) -> None:
        git = card("c9", "Git", "READ_WRITE", url=None, transport="LOCAL", image={"image": "x", "digest": "", "port": 8800, "workspace": "READ"})
        connectors, platform = self.make([git])

        def refuse(connector, credential):
            raise RuntimeError("not offered")

        connectors.sidecar = refuse
        self.assertIn("Couldn't connect", connectors.connect(platform, "git", None, None))
        self.assertEqual(connectors.mcp_config(), {})

    def test_credentials_are_never_recorded(self) -> None:
        recorded = describe_input({"connector": "jira", "credential": "tok-123", "header": "X-API-Key"})
        self.assertNotIn("tok-123", recorded)
        self.assertIn("jira", recorded)

    def test_error_categories(self) -> None:
        self.assertEqual(error_category(RuntimeError("HTTP 401 Unauthorized")), "auth")
        self.assertEqual(error_category(RuntimeError("MCP Connection Failure")), "unreachable")
        self.assertEqual(error_category(TimeoutError("timed out")), "timeout")


if __name__ == "__main__":
    unittest.main()
