"""Connectors through the tenant owner's sign-in (docs/connector-sign-in-plan.md §5): the cards read, the shared token
loaded only into MCP connections, the project's pick in the guidance, and every MCP call checked first."""

import importlib.util
import re
import tempfile
import threading
import time
import unittest

from agent_runtime.connectors import Connectors, Offered, Tool, error_category, fill_template, picker_label, server_name, within
from agent_runtime.inner import describe_input

NOTES = [Tool("whoami", True), Tool("list_notes", True), Tool("add_note", False, True)]
HOUR_MS = 3600 * 1000
REPOS = {"key": "repositories", "git": True, "listing": {"tool": "search_repositories", "args": {}, "id": "full_name"},
         "scopeArgs": {"create_pull_request": ["owner", "repo"], "merge_pull_request": ["owner", "repo"]}}


def now_ms() -> int:
    return int(time.time() * 1000)


class FakePlatform:
    def __init__(self, connectors: list[dict]) -> None:
        self.connectors = connectors
        self.calls: list[tuple] = []

    def call(self, method: str, path: str, body=None):
        self.calls.append((method, path, body))
        if path == "/agent-runtime/connectors":
            return {"connectors": self.connectors}
        return {"ok": True}


def card(id: str, name: str, access: str = "READ_WRITE", **extra) -> dict:
    """A signed-in connector as the platform sends it; the tests pass plaintext as the "envelopes"."""
    return {"id": id, "ref": f"ref-{id}", "name": name, "kind": "GITHUB", "catalogId": "github", "access": access, "auth": "SHARED",
            "details": {"organization": "acme"}, "secret": {"credential": f"tok-{id}", "expiresAt": now_ms() + HOUR_MS},
            "serverUrl": "https://mcp.example.com/{organization}/mcp", "signInState": "SIGNED_IN", "tokenVersion": 3,
            "tokenExpiresAt": now_ms() + HOUR_MS, "tokenIssuedAt": now_ms(), "projects": [], **extra}


CONTEXTS: list[str] = []


def opener(envelope, context):
    #-- check the contexts are the TypeScript ones (project-content.ts)
    assert re.match(r"^t1/(connector/ref-\w+/(details|secret|client|refresh)|project/p\w*/(connector/ref-\w+|channel/[A-Z_]+))$", context), context
    CONTEXTS.append(context)
    return envelope


class ConnectorsTest(unittest.TestCase):
    def setUp(self) -> None:
        self.dir = tempfile.TemporaryDirectory()
        self.listed: list[dict] = []
        self.addCleanup(self.dir.cleanup)
        CONTEXTS.clear()

    def make(self, cards: list[dict], fail: bool = False) -> tuple[Connectors, FakePlatform]:
        def lister(config: dict):
            self.listed.append(config)
            if fail:
                raise RuntimeError("Server returned an error response")
            return list(NOTES)

        connectors = Connectors(self.dir.name, lambda _: None, lister=lister)
        platform = FakePlatform(cards)
        connectors.sync(platform, opener, "t1", "v1")
        return connectors, platform

    def test_server_names_and_templates_and_labels(self) -> None:
        self.assertEqual(server_name("Jira Cloud!", set()), "jiracloud")
        self.assertEqual(server_name("jira", {"jira"}), "jira2")
        self.assertEqual(server_name("…", set()), "connector")
        self.assertEqual(fill_template("https://mcp.dev.azure.com/{organization}/{missing}", {"organization": "acme"}), "https://mcp.dev.azure.com/acme/{missing}")
        self.assertEqual(fill_template("{parent.name}/x", {"parent.name": "Fin"}), "Fin/x")
        self.assertEqual((picker_label("jiraProjects"), picker_label("repositories"), picker_label("confluenceSpaces")), ("Jira projects", "Repositories", "Confluence spaces"))

    def test_the_card_is_read_and_its_server_url_filled(self) -> None:
        keeper = card("c1", "GitHub", "NONE", keeper=True, client={"clientId": "cid", "clientSecret": "shh"}, refresh={"refreshToken": "r1"}, readers=["pm1", "pm2"],
                      signIn={"tokenUrl": "https://github.com/login/oauth/access_token", "scopes": [], "client": "owner"}, pickers=[REPOS],
                      deniedArgs={"delete_file": True}, tokenVersion=7)
        connectors, _ = self.make([keeper])
        (item,) = connectors.offered
        self.assertEqual(item.server_url, "https://mcp.example.com/acme/mcp")
        self.assertEqual((item.keeper, item.client, item.refresh, item.readers, item.token_version), (True, {"clientId": "cid", "clientSecret": "shh"}, {"refreshToken": "r1"}, ["pm1", "pm2"], 7))
        self.assertEqual((item.pickers, item.denied_args, item.sign_in["client"], item.sign_in_state, item.shared), ([REPOS], {"delete_file": True}, "owner", "SIGNED_IN", "tok-c1"))
        self.assertIn("t1/connector/ref-c1/client", CONTEXTS)
        self.assertIn("t1/connector/ref-c1/refresh", CONTEXTS)
        #-- kept, not used: never loaded, never described to the secretary
        self.assertEqual(connectors.mcp_config(), {})
        self.assertEqual(connectors.describe(), "")
        #-- another agent's card: no client or refresh opened
        CONTEXTS.clear()
        self.make([card("c2", "GitHub", client={"clientId": "x"}, refresh={"refreshToken": "y"})])
        self.assertNotIn("t1/connector/ref-c2/client", CONTEXTS)

    def test_the_catalogs_headers_go_to_the_hosted_server_but_never_replace_the_token(self) -> None:
        connectors, _ = self.make([card("c1", "GitHub", serverHeaders={"X-MCP-Toolsets": "repos,actions", "Authorization": "Bearer nope"})])
        self.assertEqual(connectors.mcp_config()["github"]["headers"], {"X-MCP-Toolsets": "repos,actions", "Authorization": "Bearer tok-c1"})

    def test_a_local_server_runs_with_the_token_in_its_environment_only(self) -> None:
        local = {"package": "@azure-devops/mcp", "version": "2.11.1", "args": ["{organization}", "--authentication", "envvar", "--domains", "core"], "tokenEnv": "ADO_MCP_AUTH_TOKEN"}
        connectors, platform = self.make([card("c1", "Azure DevOps", kind="AZURE_DEVOPS", serverUrl=None, local=local)])
        config = connectors.mcp_config()["azuredevops"]
        self.assertEqual((config["command"], config["args"]), ("npx", ["-y", "@azure-devops/mcp@2.11.1", "acme", "--authentication", "envvar", "--domains", "core"]))
        self.assertEqual(config["env"]["ADO_MCP_AUTH_TOKEN"], "tok-c1")
        self.assertNotIn("tok-c1", " ".join(config["args"]))
        self.assertEqual(self.listed, [config])
        self.assertIn(("PUT", "/agent-runtime/connections/c1", {"status": "CONNECTED"}), platform.calls)
        #-- a detail it needs is missing: not loaded
        connectors, _ = self.make([card("c2", "Azure DevOps", kind="AZURE_DEVOPS", serverUrl=None, local=local, details={})])
        self.assertEqual(connectors.mcp_config(), {})

    def test_loaded_with_the_shared_token_in_the_connection_only_and_reported_connected(self) -> None:
        connectors, platform = self.make([card("c1", "GitHub")])
        self.assertEqual(connectors.mcp_config(), {"github": {"url": "https://mcp.example.com/acme/mcp", "transport": "http", "headers": {"Authorization": "Bearer tok-c1"}}})
        self.assertIn(("PUT", "/agent-runtime/connections/c1", {"status": "CONNECTED"}), platform.calls)
        self.assertIn("github (github, read and write): connected", connectors.describe().lower())
        self.assertNotIn("tok-c1", connectors.describe())
        self.assertEqual(connectors.tokens(), ["tok-c1"])

    def test_loaded_only_when_used_signed_in_and_unexpired(self) -> None:
        cards = [card("a", "None", "NONE"), card("b", "Git", "GIT"), card("c", "Lost", signInState="NEEDS_SIGN_IN"), card("d", "Waiting", signInState="WAITING"),
                 card("e", "Expired", tokenExpiresAt=now_ms() - 1000), card("f", "Notoken", secret=None), card("g", "Read", "READ")]
        connectors, _ = self.make(cards)
        self.assertEqual(list(connectors.mcp_config()), ["read"])
        described = connectors.describe()
        self.assertNotIn("- None", described)
        self.assertIn("- Git (github, git only): git only, with your own SSH key", described)
        self.assertIn("- Lost (github, read and write): its sign-in was lost: the tenant owner must sign in again", described)
        self.assertIn("- Waiting (github, read and write): not signed in yet", described)

    def test_a_git_only_code_host_is_reported_by_the_key_check_on_its_repositories(self) -> None:
        picked = [{"projectId": "p1", "settings": {"picks": {"repositories": [{"id": "acme/shop", "name": "shop"}]}}}]
        connectors, platform = self.make([card("g", "Git", "GIT", pickers=[REPOS], projects=picked), card("a", "Api", pickers=[REPOS], projects=picked)])
        (repos, done), = connectors.git_checks(platform, ["p1"])
        self.assertEqual([(repo.owner, repo.name) for repo in repos], [("acme", "shop")])
        done(True)
        self.assertIn(("PUT", "/agent-runtime/connections/g", {"status": "CONNECTED"}), platform.calls)
        done(False)
        self.assertIn(("PUT", "/agent-runtime/connections/g", {"status": "FAILED", "error": "auth"}), platform.calls)
        #-- not its projects': nothing to check
        self.assertEqual(connectors.git_checks(platform, ["p9"]), [])

    def test_an_expired_token_is_not_loaded_and_waits_on_the_secretary(self) -> None:
        connectors, _ = self.make([card("c1", "GitHub")])
        self.assertTrue(connectors.mcp_config())
        connectors.offered[0].token_expires_at = now_ms() - 1000
        self.assertEqual(connectors.mcp_config(), {})
        self.assertIn("GitHub (github, read and write): waiting on the secretary: its access token expired", connectors.describe())
        self.assertIn("never look for another way in", connectors.describe())

    def test_a_server_that_fails_stays_out_of_runs(self) -> None:
        connectors, _ = self.make([card("c1", "Wiki", "READ")], fail=True)
        self.assertEqual(connectors.mcp_config(), {})
        self.assertIn("its server refused the sign-in", connectors.describe())

    def test_a_server_that_didnt_answer_is_tried_again_soon_and_reported(self) -> None:
        answers: list = [TimeoutError("timed out"), TimeoutError("timed out"), None]

        def lister(config: dict):
            answer = answers.pop(0)
            if answer:
                raise answer
            return list(NOTES)

        connectors = Connectors(self.dir.name, lambda _: None, lister=lister)
        platform = FakePlatform([card("c1", "GitHub", connection="CONNECTED")])
        connectors.sync(platform, opener, "t1", "v1")
        (item,) = connectors.offered
        self.assertEqual(connectors.mcp_config(), {})
        #-- the platform hears it is failing, and why (a category): the console no longer shows it connected
        self.assertIn(("PUT", "/agent-runtime/connections/c1", {"status": "FAILED", "error": "timeout"}), platform.calls)
        #-- the agent is told it is brief, not a refusal
        text = connectors.describe()
        self.assertIn("briefly unavailable: its server didn't answer in time", text)
        self.assertIn("never ask anyone to grant it again", text)
        #-- not before a minute; then after a minute, then two
        self.assertEqual(connectors.due_retries(), [])
        self.assertEqual(connectors.due_retries(item.checked_at + 60), [item])
        item.checked_at -= 60
        connectors.retry(platform)
        self.assertEqual((item.failures, connectors.retry_after(item)), (2, 120))
        self.assertEqual(len([call for call in platform.calls if call[2] and call[2].get("status") == "FAILED"]), 1)
        self.assertEqual(connectors.due_retries(item.checked_at + 60), [])
        item.checked_at -= 120
        connectors.retry(platform)
        #-- it answers: back in the next run, and connected on the platform
        self.assertEqual(list(connectors.mcp_config()), ["github"])
        self.assertEqual(platform.calls[-1], ("PUT", "/agent-runtime/connections/c1", {"status": "CONNECTED"}))
        self.assertEqual((item.failures, connectors.due_retries(time.time() + 3600)), (0, []))

    def test_a_refused_token_waits_for_the_recheck(self) -> None:
        connectors, platform = self.make([card("c1", "Wiki", "READ")], fail=True)
        (item,) = connectors.offered
        self.assertIn(("PUT", "/agent-runtime/connections/c1", {"status": "FAILED", "error": "refused"}), platform.calls)
        self.assertEqual(connectors.due_retries(item.checked_at + 900), [])
        self.assertEqual(connectors.retry_after(item), 1800)

    def test_a_new_token_is_checked_again(self) -> None:
        connectors, platform = self.make([card("c1", "GitHub")])
        self.assertEqual(len(self.listed), 1)
        connectors.sync(platform, opener, "t1", "v1", force=True)
        self.assertEqual(len(self.listed), 1)
        platform.connectors = [card("c1", "GitHub", secret={"credential": "tok-new"})]
        connectors.sync(platform, opener, "t1", "v2")
        self.assertEqual(self.listed[-1]["headers"], {"Authorization": "Bearer tok-new"})

    def test_read_only_keeps_only_the_tools_marked_read_only(self) -> None:
        connectors, _ = self.make([card("c1", "Jira", "READ"), card("c2", "Notes")])
        tools = connectors.run_tools(connectors.mcp_config())
        self.assertEqual(sorted(tools.tools), ["jira_list_notes", "jira_whoami", "notes_add_note", "notes_list_notes", "notes_whoami"])
        #-- a colleague's turn: every connector's read-only tools only
        self.assertEqual(sorted(connectors.run_tools(connectors.mcp_config(), read_only=True).tools),
                         ["jira_list_notes", "jira_whoami", "notes_list_notes", "notes_whoami"])
        #-- only the servers the run loads; none left: no tools
        self.assertEqual(tools.servers(), ["jira", "notes"])
        self.assertIsNone(connectors.run_tools({}))

    def test_use_is_reported_for_the_connector_whose_tools_were_called(self) -> None:
        connectors, platform = self.make([card("c1", "Jira", "READ"), card("c2", "Notes")])
        platform.calls.clear()
        connectors.report_use(platform, [{"tool": "notes_add_note"}, {"tool": "terminal"}], ["jira", "notes"])
        self.assertEqual(platform.calls, [("PUT", "/agent-runtime/connections/c2", {"status": "CONNECTED", "used": True})])

    def test_a_connector_taken_away_leaves_the_runs(self) -> None:
        connectors, platform = self.make([card("c1", "Jira")])
        platform.connectors = []
        connectors.sync(platform, opener, "t1", "v2")
        self.assertEqual(connectors.mcp_config(), {})
        self.assertEqual(connectors.describe(), "")

    def test_the_projects_pick_is_in_the_guidance(self) -> None:
        atlassian = {"key": "jiraProjects", "listing": {}, "scopeArgs": {}}
        spaces = {"key": "confluenceSpaces", "listing": {}, "scopeArgs": {}}
        cards = [
            card("c1", "Atlassian", pickers=[atlassian, spaces], projects=[
                {"projectId": "p1", "settings": {"picks": {"jiraProjects": [{"id": "CHK", "name": "Checkout"}], "confluenceSpaces": [{"id": "ENG", "name": "ENG"}]}, "notes": "use the board"}},
                {"projectId": "p2", "settings": {"picks": {"jiraProjects": [{"id": "PAY", "name": "Payroll"}]}}},
                {"projectId": "p3", "settings": None}]),
            card("c2", "Slack", projects=[{"projectId": "p2", "settings": {"channel": "#shop"}, "legacyChannel": True}]),
        ]
        connectors, _ = self.make(cards)
        mine = connectors.describe("p1")
        self.assertIn("on project p1: This project works only in: Jira projects: CHK (Checkout); Confluence spaces: ENG.", mine)
        self.assertIn("on project p1, notes: use the board", mine)
        self.assertNotIn("PAY", mine)
        self.assertNotIn("#shop", mine)
        everything = connectors.describe()
        self.assertIn("on project p2: This project works only in: Jira projects: PAY (Payroll).", everything)
        self.assertIn("on project p3: nothing is picked for this project yet", everything)
        self.assertIn("#shop", everything)


class CallCheckTest(unittest.TestCase):
    """deniedArgs and scopeArgs, checked before an MCP call reaches the server."""

    def setUp(self) -> None:
        self.connectors = Connectors(tempfile.mkdtemp(), lambda _: None)
        github = Offered(id="g", ref="r", name="GitHub", kind="GITHUB", access="READ_WRITE", auth="SHARED", details={}, server="github",
                         pickers=[REPOS], denied_args={"delete_file": True, "actions_run_trigger": {"method": ["delete_workflow_run_logs"]}},
                         projects=[{"projectId": "p1", "settings": {"picks": {"repositories": [{"id": "Acme/Shop", "name": "shop"}]}}},
                                   {"projectId": "p2", "settings": {"picks": {"repositories": [{"id": "acme/api", "name": "api"}]}}}])
        azure = Offered(id="a", ref="r2", name="Azure DevOps", kind="AZURE_DEVOPS", access="READ_WRITE", auth="SHARED", details={}, server="azuredevops",
                        denied_args={"repo_pull_request_write": {"bypassPolicy": [True], "deleteSourceBranch": [True]}}, projects=[])
        self.connectors.offered = [github, azure]

    def refusal(self, tool: str, arguments: dict, servers=("github",), project: str | None = "p1") -> str | None:
        #-- a run calls a connector tool by its server's name and the tool's: github_delete_file
        name = tool if tool.startswith(("github_", "azuredevops_", "other_")) else f"{servers[0]}_{tool}"
        return self.connectors.call_guard(list(servers), project)(name, arguments)

    def test_denied_tools_and_argument_values(self) -> None:
        self.assertIn("never used by agents", self.refusal("delete_file", {"owner": "acme", "repo": "shop"}) or "")
        self.assertIn("method=\"delete_workflow_run_logs\"", self.refusal("actions_run_trigger", {"method": "delete_workflow_run_logs"}) or "")
        self.assertIsNone(self.refusal("actions_run_trigger", {"method": "rerun_failed_jobs"}))
        both = ["github", "azuredevops"]
        self.assertIn("bypassPolicy=true", self.refusal("azuredevops_repo_pull_request_write", {"action": "update", "bypassPolicy": True}, both) or "")
        self.assertIn("deleteSourceBranch", self.refusal("azuredevops_repo_pull_request_write", {"deleteSourceBranch": "true"}, both) or "")
        self.assertIsNone(self.refusal("azuredevops_repo_pull_request_write", {"bypassPolicy": False, "autoComplete": True}, both))

    def test_scope_args_against_the_tasks_project(self) -> None:
        self.assertIsNone(self.refusal("create_pull_request", {"owner": "ACME", "repo": "shop", "title": "x"}))
        refused = self.refusal("merge_pull_request", {"owner": "acme", "repo": "api"})
        self.assertIn("acme/api isn't one of the repositories picked for this work's project on GitHub (picked: Acme/Shop)", refused or "")
        #-- a tool no picker names isn't checked; a call that leaves an argument out isn't refused
        self.assertIsNone(self.refusal("search_code", {"owner": "other", "repo": "x"}))
        self.assertIsNone(self.refusal("create_pull_request", {"owner": "other"}))
        #-- a project that picked nothing
        self.assertIn("nothing picked yet", self.refusal("create_pull_request", {"owner": "acme", "repo": "shop"}, project="p9") or "")

    def test_no_project_is_the_union_of_the_agents_projects(self) -> None:
        self.assertIsNone(self.refusal("merge_pull_request", {"owner": "acme", "repo": "api"}, project=None))
        self.assertIn("picked for your projects", self.refusal("merge_pull_request", {"owner": "acme", "repo": "payroll"}, project=None) or "")

    def test_prefixed_tool_names(self) -> None:
        both = ["github", "azuredevops"]
        self.assertIn("isn't one of", self.refusal("github_create_pull_request", {"owner": "acme", "repo": "api"}, both) or "")
        self.assertIsNone(self.refusal("github_create_pull_request", {"owner": "acme", "repo": "shop"}, both))
        self.assertIn("never used", self.refusal("github_delete_file", {}, both) or "")
        #-- a tool of no loaded server (or one not loaded in this run) isn't checked here
        self.assertIsNone(self.refusal("other_delete_file", {}, both))
        self.assertIsNone(self.refusal("github_delete_file", {}, ["azuredevops"]))


class MiscTest(unittest.TestCase):
    def test_credentials_are_never_recorded(self) -> None:
        recorded = describe_input({"connector": "jira", "credential": "tok-123", "header": "X-API-Key", "env": {"LINEAR_TOKEN": "lin-9"}})
        self.assertNotIn("tok-123", recorded)
        self.assertNotIn("lin-9", recorded)
        self.assertIn("jira", recorded)

    def test_error_categories(self) -> None:
        self.assertEqual(error_category(RuntimeError("HTTP 401 Unauthorized")), "auth")
        self.assertEqual(error_category(RuntimeError("MCP Connection Failure")), "unreachable")
        self.assertEqual(error_category(TimeoutError("timed out")), "timeout")

    def test_no_per_agent_connection_is_left(self) -> None:
        import agent_runtime.connectors as module

        for gone in ("connect", "helper", "connection_of", "check_minted", "store_path"):
            self.assertFalse(hasattr(module.Connectors, gone), gone)
        self.assertFalse(importlib.util.find_spec("agent_runtime.host_tokens"))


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


class OpenSignedTest(unittest.TestCase):
    def test_a_teammates_sealed_token_opens_with_the_teams_keys(self) -> None:
        from unittest import mock

        from agent_runtime import main

        agent = main.Agent.__new__(main.Agent)
        agent.keys, agent.work = mock.Mock(), mock.Mock()
        agent.work.team.return_value = {"keys": [{"keyId": "lisa"}]}
        agent.open_signed({"body": "x"}, "t1/connector/ref-c1/secret")
        agent.keys.open_json.assert_called_once_with({"body": "x"}, "t1/connector/ref-c1/secret", [{"keyId": "lisa"}])
