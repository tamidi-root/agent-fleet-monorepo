"""Connector tools on demand (design/connector-tools-on-demand-plan.md): a run lists them in its prompt, describes and
calls them through two fixed tools, each call checked first and made on the session's own connections, and records
each call as the connector tool it called."""

import json
import tempfile
import threading
import time
import unittest
from types import SimpleNamespace
from unittest import mock

import openhands.sdk
import openhands.sdk.context.condenser

from agent_runtime import connectors as module, inner
from agent_runtime.connectors import CALL_OUTPUT_MAX, Connectors, Offered, ServerPool, Tool
from agent_runtime.inner import CALL_TOOL, DESCRIBE_TOOL, Finisher, Sessions, run_agent
from agent_runtime.llm import Provider

from test_sessions import FakeConversation

PR_SCHEMA = {"type": "object", "properties": {"owner": {"type": "string"}, "repo": {"type": "string"}}, "required": ["owner", "repo"]}
GITHUB_TOOLS = [
    Tool("list_pull_requests", True, True, "List pull requests in a repository. Filters by state and base.", PR_SCHEMA),
    Tool("merge_pull_request", False, True, "Merge a pull request.", PR_SCHEMA),
    Tool("whoami", True, False, "", {}),
]


def github(access: str = "READ_WRITE") -> Offered:
    return Offered(id="g", ref="r", name="GitHub", kind="GITHUB", access=access, auth="SHARED", details={}, server="github", shared="tok-secret-1",
                   server_url="https://mcp.example.com", tools=list(GITHUB_TOOLS), checked_at=time.time(), token_expires_at=int(time.time() * 1000) + 3600_000)


class FakeClient:
    """An open MCP connection: its tools by name; a call answers from `answers` (an exception is raised)."""

    def __init__(self, answers: dict) -> None:
        self.answers = answers
        self.calls: list[tuple] = []
        self.closed = threading.Event()
        self.tools = [SimpleNamespace(name=name, executor=SimpleNamespace(server_tool_name=name)) for name in answers]

    def call_tool_mcp(self, name: str, arguments: dict):
        self.calls.append((name, arguments))
        answer = self.answers[name]
        if isinstance(answer, BaseException):
            raise answer
        return SimpleNamespace(content=[SimpleNamespace(text=answer)], isError=False)

    def call_async_from_sync(self, method, timeout=None, **kwargs):  # noqa: ARG002 - the SDK's signature
        return method(**kwargs)

    def sync_close(self) -> None:
        self.closed.set()


class RunToolsTest(unittest.TestCase):
    def setUp(self) -> None:
        self.connectors = Connectors(tempfile.mkdtemp(), lambda _: None)
        self.connectors.offered = [github()]
        self.configs = {"github": {"url": "https://mcp.example.com"}}

    def test_the_index_lists_each_tool_in_a_line_by_connector(self) -> None:
        index = self.connectors.run_tools(self.configs).index()
        self.assertIn("describe_tool", index)
        self.assertIn("GitHub\n- github_list_pull_requests: List pull requests in a repository.\n", index)
        #-- a tool without a description: its name alone
        self.assertTrue(index.endswith("\n- github_whoami"))
        #-- only the first sentence, never the schema: that is describe_tool's
        self.assertNotIn("Filters by state", index)
        self.assertNotIn("properties", index)

    def test_a_long_first_sentence_is_cut(self) -> None:
        self.assertEqual(len(Tool("t", True, description="x" * 300).summary()), module.INDEX_LINE_MAX)

    def test_read_only_access_lists_only_read_only_tools(self) -> None:
        self.connectors.offered = [github("READ")]
        self.assertEqual(sorted(self.connectors.run_tools(self.configs).tools), ["github_list_pull_requests", "github_whoami"])

    def test_describe_gives_the_schema_and_refuses_what_isnt_listed(self) -> None:
        self.connectors.offered = [github("READ")]
        described = json.loads(self.connectors.run_tools(self.configs).describe(["github_list_pull_requests", "github_merge_pull_request"]))
        self.assertEqual(described[0]["input_schema"], PR_SCHEMA)
        self.assertIn("Filters by state", described[0]["description"])
        self.assertIn("not one of your connector tools", described[1]["error"])

    def test_a_call_is_checked_first_and_never_reaches_the_server_when_refused(self) -> None:
        self.connectors.offered = [github("READ")]
        tools = self.connectors.run_tools(self.configs)
        pool = mock.Mock()
        self.assertTrue(tools.call(pool, "github_merge_pull_request", {"owner": "a", "repo": "b"}).startswith("Refused:"))
        self.assertTrue(tools.call(pool, "github_list_pull_requests", {"owner": "a"}).startswith("Error: github_list_pull_requests needs repo"))
        self.connectors.offered[0].denied_args = {"whoami": True}
        self.assertIn("never used by agents", tools.call(pool, "github_whoami", {}))
        pool.call.assert_not_called()

    def test_a_call_goes_to_the_server_by_its_own_name_and_a_long_answer_is_cut(self) -> None:
        tools = self.connectors.run_tools(self.configs)
        pool = mock.Mock()
        pool.call.return_value = "x" * (CALL_OUTPUT_MAX + 10)
        answer = tools.call(pool, "github_list_pull_requests", {"owner": "a", "repo": "b"})
        pool.call.assert_called_once_with("github", {"url": "https://mcp.example.com"}, "list_pull_requests", {"owner": "a", "repo": "b"})
        self.assertTrue(answer.endswith("[cut: 10 more characters]"))

    def test_a_failed_call_says_why_without_the_token(self) -> None:
        tools = self.connectors.run_tools(self.configs)
        pool = mock.Mock()
        pool.call.side_effect = RuntimeError("HTTP 401 Unauthorized for tok-secret-1")
        answer = tools.call(pool, "github_whoami", {})
        self.assertTrue(answer.startswith("Error: github_whoami on GitHub failed (auth)"))
        self.assertNotIn("tok-secret-1", answer)


class ServerPoolTest(unittest.TestCase):
    def test_one_connection_per_server_kept_until_closed(self) -> None:
        clients: list[FakeClient] = []

        def opener(server, config, timeout):  # noqa: ARG001
            clients.append(FakeClient({"whoami": "me", "list": "[]"}))
            return clients[-1]

        pool = ServerPool(opener)
        self.assertEqual(pool.call("github", {}, "whoami", {}), "me")
        self.assertEqual(pool.call("github", {}, "list", {"a": 1}), "[]")
        self.assertEqual(len(clients), 1)
        self.assertEqual(clients[0].calls, [("whoami", {}), ("list", {"a": 1})])
        pool.close()
        self.assertTrue(clients[0].closed.wait(2))

    def test_a_broken_connection_is_closed_and_the_next_call_opens_one(self) -> None:
        clients: list[FakeClient] = []

        def opener(server, config, timeout):  # noqa: ARG001
            clients.append(FakeClient({"whoami": ConnectionError("gone") if not clients else "me"}))
            return clients[-1]

        pool = ServerPool(opener)
        with self.assertRaises(ConnectionError):
            pool.call("github", {}, "whoami", {})
        self.assertTrue(clients[0].closed.wait(2))
        self.assertEqual(pool.call("github", {}, "whoami", {}), "me")
        self.assertEqual(len(clients), 2)

    def test_an_answer_with_an_error_keeps_the_connection(self) -> None:
        client = FakeClient({"whoami": "x"})
        client.call_tool_mcp = lambda name, arguments: SimpleNamespace(content=[SimpleNamespace(text="no such repo")], isError=True)  # noqa: ARG005
        pool = ServerPool(lambda *_: client)
        with self.assertRaisesRegex(RuntimeError, "no such repo"):
            pool.call("github", {}, "whoami", {})
        self.assertIn("github", pool.clients)


class FakeAction:
    def __init__(self, id: str, tool_name: str, **data) -> None:
        self.id, self.tool_name, self.data = id, tool_name, data
        self.action = SimpleNamespace(model_dump=lambda exclude=None: dict(data))  # noqa: ARG005


class FakeObservation:
    def __init__(self, action_id: str, tool_name: str, message: str) -> None:
        self.action_id, self.tool_name = action_id, tool_name
        self.observation = SimpleNamespace(message=message)


class Other:
    pass


class RunWithConnectorToolsTest(unittest.TestCase):
    """run_agent with OpenHands faked: no server goes to OpenHands; the index is in the prompt; call_tool calls through
    the session's pool, and the call is recorded as the connector tool."""

    def setUp(self) -> None:
        FakeConversation.made, FakeConversation.script = [], []
        self.tools: dict = {}
        self.agents: list[dict] = []

        def custom_tool(name, description, fields, optional, run):  # noqa: ARG001
            self.tools[name] = run
            return f"fleet_{name}"

        self.pool = mock.Mock()
        self.pool.call.return_value = "[#7 Fix login]"
        patches = [
            mock.patch.object(openhands.sdk, "Conversation", FakeConversation),
            mock.patch.object(openhands.sdk, "Agent", lambda **kwargs: self.agents.append(kwargs) or kwargs),
            mock.patch.object(openhands.sdk, "AgentContext", lambda **kwargs: kwargs),
            mock.patch.object(openhands.sdk.context.condenser, "LLMSummarizingCondenser", lambda **kwargs: kwargs),
            mock.patch.object(inner, "_custom_tool", custom_tool),
            mock.patch.object(inner, "_file_editor_tool", lambda: "fleet_file_editor"),
            mock.patch.object(inner, "make_llm", lambda *args: object()),
            mock.patch.object(inner, "run_cost", lambda provider, llm: 0.0),
            mock.patch.object(inner, "browser_available", lambda: False),
            mock.patch.object(inner, "ServerPool", lambda: self.pool),
            mock.patch.object(inner, "event_types", lambda: (FakeAction, Other, Other, Other, FakeObservation)),
        ]
        for patch in patches:
            patch.start()
            self.addCleanup(patch.stop)
        connectors = Connectors(tempfile.mkdtemp(), lambda _: None)
        connectors.offered = [github()]
        self.run_tools = connectors.run_tools({"github": {"url": "https://mcp.example.com"}})

    def test_the_agent_calls_through_two_fixed_tools_and_the_call_is_recorded_as_the_connector_tool(self) -> None:
        captured: list[dict] = []
        arguments = {"owner": "acme", "repo": "shop"}

        def work() -> None:
            conversation = FakeConversation.made[-1]
            emit = conversation.kwargs["callbacks"][0]
            described = self.tools[DESCRIBE_TOOL]({"names": ["github_list_pull_requests"]})
            emit(FakeAction("a1", DESCRIBE_TOOL, names=["github_list_pull_requests"]))
            emit(FakeObservation("a1", DESCRIBE_TOOL, described))
            answer = self.tools[CALL_TOOL]({"name": "github_list_pull_requests", "arguments": arguments})
            emit(FakeAction("a2", CALL_TOOL, name="github_list_pull_requests", arguments=arguments))
            emit(FakeObservation("a2", CALL_TOOL, answer))
            refused = self.tools[CALL_TOOL]({"name": "github_delete_repo", "arguments": {}})
            emit(FakeAction("a3", CALL_TOOL, name="github_delete_repo", arguments={}))
            emit(FakeObservation("a3", CALL_TOOL, refused))
            self.tools["hand_in"]({"note": "done"})

        FakeConversation.script.append(work)
        finisher = Finisher("hand_in", "Hand it in", {"note": (str, "A note")}, lambda args: None)
        result, _ = run_agent(Provider("ANTHROPIC", ["m"]), "m", "c", "system", "List the PRs.", tempfile.mkdtemp(), [finisher],
                              captured=captured, connector_tools=self.run_tools, sessions=Sessions(), session_key="k")
        self.assertEqual(result, {"tool": "hand_in", "note": "done"})
        agent = self.agents[0]
        self.assertNotIn("mcp_config", agent)
        self.assertNotIn("filter_tools_regex", agent)
        self.assertIn("- github_list_pull_requests: List pull requests in a repository.", agent["agent_context"]["system_message_suffix"])
        self.pool.call.assert_called_once_with("github", {"url": "https://mcp.example.com"}, "list_pull_requests", arguments)
        #-- describe_tool isn't evidence; each call is recorded as the connector tool, with its own arguments
        self.assertEqual([(call["tool"], call["failed"]) for call in captured], [("github_list_pull_requests", False), ("github_delete_repo", True)])
        self.assertEqual(json.loads(captured[0]["input"]), arguments)
        self.assertEqual(captured[0]["output"], "[#7 Fix login]")

    def test_the_sessions_pool_closes_with_it(self) -> None:
        FakeConversation.script.append(lambda: self.tools[CALL_TOOL]({"name": "github_whoami"}))
        run_agent(Provider("ANTHROPIC", ["m"]), "m", "c", "system", "Who am I?", tempfile.mkdtemp(), [], connector_tools=self.run_tools)
        self.pool.close.assert_called_once()


if __name__ == "__main__":
    unittest.main()
