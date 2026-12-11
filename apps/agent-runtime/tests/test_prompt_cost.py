"""What each model call of a run carries, and how it is cached (design/prompt-cost-plan.md): the tools' prefix kept an
hour, measured per run; our rare tools listed instead of loaded; knowledge_write the same in every turn."""

import json
import tempfile
import unittest
from types import SimpleNamespace
from unittest import mock

import openhands.sdk
import openhands.sdk.context.condenser
from pydantic import SecretStr

from routed_tools import RoutedTools
from agent_runtime import inner
from agent_runtime.inner import CALL_TOOL, DESCRIBE_TOOL, Finisher, Helper, OnDemand, Session, first_step_cache, helper_schema, mark_prefix_ttl, prefix_hash, run_agent
from agent_runtime.llm import Provider

from test_connector_tools import FakeAction, FakeObservation, Other
from test_sessions import FakeConversation


class PrefixCacheTest(unittest.TestCase):
    def test_the_sdk_marks_the_static_system_block_an_hour_and_the_conversation_five_minutes(self) -> None:
        #-- against the pinned SDK itself: an upgrade that moves the marker fails here
        from openhands.sdk import LLM, Message, TextContent

        inner.cache_prefix_longer()
        llm = LLM(model="litellm_proxy/claude-sonnet-5-5", api_key=SecretStr("x"), base_url="http://proxy", usage_id="test")
        out = llm.format_messages_for_llm([Message(role="system", content=[TextContent(text="static"), TextContent(text="ours\n<CURRENT_DATETIME>now</CURRENT_DATETIME>")]),
                                           Message(role="user", content=[TextContent(text="hi")])])
        self.assertEqual(out[0]["content"][0]["cache_control"], {"type": "ephemeral", "ttl": "1h"})
        #-- our standing prompt is cached too, the moment after it isn't
        self.assertEqual((out[0]["content"][1]["text"], out[0]["content"][1]["cache_control"]), ("ours\n", {"type": "ephemeral", "ttl": "1h"}))
        self.assertEqual(out[0]["content"][2], {"type": "text", "text": "<CURRENT_DATETIME>now</CURRENT_DATETIME>"})
        self.assertEqual(out[1]["content"][0]["cache_control"], {"type": "ephemeral"})

    def test_only_the_first_marker_of_a_system_message(self) -> None:
        messages = [{"role": "system", "content": [{"text": "a", "cache_control": {"type": "ephemeral"}}, {"text": "b", "cache_control": {"type": "ephemeral"}}]},
                    {"role": "user", "content": [{"text": "c", "cache_control": {"type": "ephemeral"}}]}]
        mark_prefix_ttl(messages)
        self.assertEqual([block["cache_control"] for block in messages[0]["content"]], [{"type": "ephemeral", "ttl": "1h"}, {"type": "ephemeral"}])
        #-- the standing prompt after the first marker gets its own, before the time
        split = [{"role": "system", "content": [{"type": "text", "text": "static", "cache_control": {"type": "ephemeral"}},
                                                {"type": "text", "text": "You are Eli.\n<CURRENT_DATETIME>12:01</CURRENT_DATETIME>"}]}]
        mark_prefix_ttl(split)
        self.assertEqual([(b["text"], b.get("cache_control")) for b in split[0]["content"]],
                         [("static", {"type": "ephemeral", "ttl": "1h"}), ("You are Eli.\n", {"type": "ephemeral", "ttl": "1h"}), ("<CURRENT_DATETIME>12:01</CURRENT_DATETIME>", None)])
        self.assertEqual(messages[1]["content"][0]["cache_control"], {"type": "ephemeral"})
        #-- no system message, or one without blocks: unchanged
        self.assertEqual(mark_prefix_ttl([{"role": "user", "content": "x"}]), [{"role": "user", "content": "x"}])
        self.assertEqual(mark_prefix_ttl([]), [])


class SameToolsTest(unittest.TestCase):
    def test_the_file_editor_reads_the_same_in_every_folder(self) -> None:
        #-- OpenHands names the run's folder in it; tools start the cached prefix, so each task would have its own
        from openhands.tools.file_editor.definition import TOOL_DESCRIPTION

        said = lambda folder: (f"{TOOL_DESCRIPTION}\n\nYour current working directory is: {folder}\n"  # noqa: E731
                               "When exploring project structure, start with this directory instead of the root filesystem.")
        one, other = inner.same_for_every_run(said("/fleet/work/t1"), "/fleet/work/t1"), inner.same_for_every_run(said("/fleet/work/t2"), "/fleet/work/t2")
        self.assertEqual(one, other)
        self.assertNotIn("/fleet/work", one)
        self.assertIn(inner.WORKING_FOLDER_SAID, one)


class MeasureTest(unittest.TestCase):
    def test_the_prefix_fingerprint_follows_the_tools_and_the_static_prompt(self) -> None:
        tool = lambda text: mock.Mock(to_openai_tool=mock.Mock(return_value={"d": text}))  # noqa: E731
        one = SimpleNamespace(tools_map={"a": tool("x"), "b": tool("y")}, static_system_message="s")
        self.assertEqual(prefix_hash(one), prefix_hash(SimpleNamespace(tools_map={"a": tool("x"), "b": tool("y")}, static_system_message="s")))
        self.assertNotEqual(prefix_hash(one), prefix_hash(SimpleNamespace(tools_map={"a": tool("x"), "b": tool("z")}, static_system_message="s")))
        self.assertNotEqual(prefix_hash(one), prefix_hash(SimpleNamespace(tools_map={"b": tool("y"), "a": tool("x")}, static_system_message="s")))
        self.assertEqual(len(prefix_hash(one)), 10)

    def test_the_first_call_of_the_run_not_of_the_conversation(self) -> None:
        usage = lambda read, write: SimpleNamespace(cache_read_tokens=read, cache_write_tokens=write)  # noqa: E731
        llm = SimpleNamespace(metrics=SimpleNamespace(token_usages=[usage(0, 900), usage(900, 0), usage(800, 100)]))
        self.assertEqual(first_step_cache(llm, 2), (800, 100))
        self.assertIsNone(first_step_cache(llm, 3))


def listed(tool: str, run=None, **fields) -> Helper:
    return Helper(tool, f"{tool.replace('_', ' ').capitalize()}. More detail here.", fields or {"what": (str, "What")}, run or (lambda args: f"{tool}: {args}"))


class OnDemandTest(unittest.TestCase):
    def setUp(self) -> None:
        self.session = Session("k", "s", tempfile.mkdtemp(), False)
        self.addCleanup(self.session.close)
        self.write = listed("knowledge_write", scope=(str, "Where"), name=(str, "Its name"))
        self.write.optional = {"file": (str, "An attachment")}
        self.session.tools = {"knowledge_write": lambda args: f"written {args}"}
        self.listed = OnDemand([self.write], None)

    def test_listed_by_name_and_first_sentence(self) -> None:
        self.assertIn("- knowledge_write: Knowledge write.", self.listed.index())
        self.assertNotIn("More detail", self.listed.index())

    def test_described_as_a_json_schema(self) -> None:
        [described] = json.loads(self.listed.describe(["knowledge_write"]))
        self.assertEqual(described["input_schema"]["required"], ["scope", "name"])
        self.assertEqual(described["input_schema"]["properties"]["file"], {"type": "string", "description": "An attachment"})
        self.assertEqual(helper_schema(Helper("t", "T.", {"names": (list[str], "Names")}, lambda a: ""))["properties"]["names"],
                         {"type": "array", "description": "Names", "items": {"type": "string"}})
        self.assertIn("error", json.loads(self.listed.describe(["set_rule"]))[0])

    def test_called_through_the_session_with_its_own_arguments_only(self) -> None:
        self.assertEqual(self.listed.call(self.session, "knowledge_write", {"scope": "company", "name": "VAT", "other": 1}),
                         "written {'scope': 'company', 'name': 'VAT'}")
        self.assertTrue(self.listed.call(self.session, "knowledge_write", {"scope": "company"}).startswith("Error: knowledge_write needs name"))
        #-- a helper this run doesn't have is never called
        self.assertTrue(self.listed.call(self.session, "set_rule", {}).startswith("Refused:"))

    def test_a_loaded_tool_asked_about_is_never_denied(self) -> None:
        """Asked about a tool it has loaded (hand_over_browser), describe_tool says it has it: an error there made an agent
        tell the tenant owner it couldn't hand its browser over."""
        hand = listed("hand_over_browser", reason=(str, "What to do"))
        self.session.tools["hand_over_browser"] = lambda args: f"handed {args}"
        with_loaded = OnDemand([self.write], None, [hand])
        [described] = json.loads(with_loaded.describe(["hand_over_browser"]))
        self.assertNotIn("error", described)
        self.assertEqual(described["input_schema"]["required"], ["reason"])
        self.assertIn("Call it directly", described["note"])
        self.assertEqual(with_loaded.call(self.session, "hand_over_browser", {"reason": "tick the box"}), "handed {'reason': 'tick the box'}")
        self.assertNotIn("hand_over_browser", with_loaded.index())


class RunListsRareToolsTest(unittest.TestCase):
    """run_agent with OpenHands faked: a rare helper isn't a tool of the conversation; it is listed, and call_tool runs it
    (recorded under its own name)."""

    def setUp(self) -> None:
        FakeConversation.made, FakeConversation.script = [], []
        self.tools = RoutedTools(lambda: FakeConversation.made[-1])
        self.agents: list[dict] = []


        patches = [
            mock.patch.object(openhands.sdk, "Conversation", FakeConversation),
            mock.patch.object(openhands.sdk, "Agent", lambda **kwargs: self.agents.append(kwargs) or kwargs),
            mock.patch.object(openhands.sdk, "AgentContext", lambda **kwargs: kwargs),
            mock.patch.object(openhands.sdk.context.condenser, "LLMSummarizingCondenser", lambda **kwargs: kwargs),
            mock.patch.object(inner, "_custom_tool", self.tools.custom_tool),
            mock.patch.object(inner, "_file_editor_tool", lambda: "fleet_file_editor"),
            mock.patch.object(inner, "make_llm", lambda *args: object()),
            mock.patch.object(inner, "run_cost", lambda provider, llm: 0.0),
            mock.patch.object(inner, "browser_available", lambda: False),
            mock.patch.object(inner, "event_types", lambda: (FakeAction, Other, Other, Other, FakeObservation)),
        ]
        for patch in patches:
            patch.start()
            self.addCleanup(patch.stop)

    def test_rare_helpers_are_listed_and_called_through_call_tool(self) -> None:
        captured: list[dict] = []
        calls: list[dict] = []
        helpers = [listed("memory_search"), listed("set_rule", lambda args: calls.append(args) or "Kept.", rule=(str, "The rule")),
                   Helper("list_projects", "List the company's projects (from the platform).", {}, lambda args: "p1", on_demand=True)]

        def work() -> None:
            emit = FakeConversation.made[-1].kwargs["callbacks"][0]
            answer = self.tools[CALL_TOOL]({"name": "set_rule", "arguments": {"rule": "Invoices in VND"}})
            emit(FakeAction("a1", CALL_TOOL, name="set_rule", arguments={"rule": "Invoices in VND"}))
            emit(FakeObservation("a1", CALL_TOOL, answer))
            self.tools["hand_in"]({"note": answer})

        FakeConversation.script.append(work)
        finisher = Finisher("hand_in", "Hand it in", {"note": (str, "A note")}, lambda args: None)
        result, _ = run_agent(Provider("ANTHROPIC", ["m"]), "m", "c", "system", "Keep the rule.", tempfile.mkdtemp(), [finisher], helpers=helpers, captured=captured)
        self.assertEqual(result, {"tool": "hand_in", "note": "Kept."})
        self.assertEqual(calls, [{"rule": "Invoices in VND"}])
        #-- loaded: the finisher, memory_search and the two fixed tools; listed: set_rule (ours) and list_projects (the platform's)
        self.assertEqual(set(self.tools), {"hand_in", "memory_search", DESCRIBE_TOOL, CALL_TOOL})
        suffix = self.agents[0]["agent_context"]["system_message_suffix"]
        self.assertIn("- set_rule: Set rule.", suffix)
        self.assertIn("- list_projects: List the company's projects (from the platform).", suffix)
        self.assertEqual([call["tool"] for call in captured], ["set_rule"])

    def test_a_run_with_nothing_listed_has_no_extra_tools(self) -> None:
        FakeConversation.script.append(lambda: self.tools["hand_in"]({"note": "x"}))
        finisher = Finisher("hand_in", "Hand it in", {"note": (str, "A note")}, lambda args: None)
        run_agent(Provider("ANTHROPIC", ["m"]), "m", "c", "system", "Do it.", tempfile.mkdtemp(), [finisher], helpers=[listed("memory_search")])
        self.assertEqual(set(self.tools), {"hand_in", "memory_search"})
        self.assertEqual(self.agents[0]["agent_context"]["system_message_suffix"], "system")


class KnowledgeWriteIsTheSameEveryTurnTest(unittest.TestCase):
    def test_its_definition_doesnt_depend_on_what_is_attached(self) -> None:
        from agent_runtime.tasks import TaskLoop

        loop = TaskLoop.__new__(TaskLoop)
        loop.agent = SimpleNamespace(knowledge=SimpleNamespace(writes_company=True, writes_projects=False, items=[]))

        def write_helper(files):
            return next(helper for helper in loop.knowledge_helpers(None, True, files) if helper.name == "knowledge_write")

        bare, attached = write_helper([]), write_helper([{"name": "price-list.xlsx"}])
        self.assertEqual((bare.description, bare.fields, bare.optional), (attached.description, attached.fields, attached.optional))
        self.assertIn("file", attached.optional)
        self.assertNotIn("price-list.xlsx", json.dumps([attached.description, str(attached.optional)]))


if __name__ == "__main__":
    unittest.main()
