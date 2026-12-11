import os
import tempfile
import unittest
from types import SimpleNamespace
from unittest import mock

from agent_runtime import identity, llm, model_adapters, tasks
from agent_runtime.llm import Provider
from agent_runtime.memory import Memory
from agent_runtime.tasks import TaskLoop


class MeteringTest(unittest.TestCase):
    """Every call's tokens are reported, cache reads priced as cache reads; the stable prefix is marked for caching."""

    def setUp(self) -> None:
        self.seen: list[dict] = []
        llm.on_usage = self.seen.append
        self.addCleanup(setattr, llm, "on_usage", None)

    def call(self, system) -> dict:
        answer = {"content": [{"type": "text", "text": "ok"}], "stop_reason": "end_turn",
                  "usage": {"input_tokens": 100, "cache_read_input_tokens": 6000, "cache_creation_input_tokens": 0, "output_tokens": 20}}
        with mock.patch.object(model_adapters, "post", return_value=answer) as posted:
            reply = llm.complete(Provider("ANTHROPIC", ["claude-sonnet-5-5"], key="k"), "claude-sonnet-5-5", system, [], "hi")
        self.reply = reply
        return posted.call_args.args[2]

    def test_the_stable_prefix_is_cached_and_the_rest_is_not(self) -> None:
        body = self.call(["the rules", "this message"])
        self.assertEqual(body["system"], [{"type": "text", "text": "the rules", "cache_control": {"type": "ephemeral"}}, {"type": "text", "text": "this message"}])

    def test_each_call_reports_its_step_and_a_cache_read_costs_a_tenth(self) -> None:
        self.call("the rules")
        usage = self.seen[0]
        self.assertEqual((usage["step"], usage["input"], usage["cache_read"], usage["output"]), ("call", 6100, 6000, 20))
        self.assertAlmostEqual(self.reply.cost_usd, (100 * 3 + 6000 * 0.3 + 20 * 15) / 1_000_000)


class PromptSizeTest(unittest.TestCase):
    def setUp(self) -> None:
        self.dir = tempfile.TemporaryDirectory()
        self.addCleanup(self.dir.cleanup)
        self.memory = Memory(os.path.join(self.dir.name, "memory.db"))
        identity.seed_self(self.memory, {"name": "Steve", "role": "PROJECT_MANAGER", "email": "steve@tamidi.com"}, {"id": "u1", "name": "Thong", "emails": ["thong@tamidi.com"]})
        skills = [{"skillId": skill, "name": skill, "instructions": f"{skill} " * 400} for skill in
                  ("task-protocol", "owner-help", "identity", "workplace-messaging", "verification", "self-reflection", "delegation")]
        loop = TaskLoop.__new__(TaskLoop)
        loop.agent = SimpleNamespace(config={"tenantId": "t", "agentId": "pm", "role": "PROJECT_MANAGER", "name": "Steve"}, skills=skills, knowledge=None, connectors=None)
        loop.memory = self.memory
        loop.log = lambda _: None
        self.loop = loop

    def test_a_step_that_only_thinks_about_the_work_gets_a_lean_prompt(self) -> None:
        with mock.patch.object(TaskLoop, "computer_text", return_value="the computer"):
            full, lean = self.loop.system("delegation"), self.loop.system("delegation", lean=True)
        self.assertIn("owner-help", full)
        for absent in ("workplace-messaging", "verification", "owner-help", "the computer"):
            self.assertNotIn(absent, lean)
        self.assertIn("delegation", lean)
        self.assertLess(len(lean), len(full))

    def test_a_work_run_has_only_its_protocol_in_the_prompt_and_loads_the_rest(self) -> None:
        with mock.patch.object(TaskLoop, "computer_text", return_value="the computer"):
            one, other = self.loop.work_system({"id": "t1"}), self.loop.work_system({"id": "t2"})
        #-- the same prompt for every task: cached once
        self.assertEqual(one, other)
        for absent in ("workplace-messaging", "verification", "self-reflection"):
            self.assertNotIn(absent, one)
        #-- a manager's run decides who does what itself (give_part): its delegation skill is in the prompt; an engineer's isn't
        for present in ("task-protocol", "owner-help", "the computer", identity.TRUST_PROTOCOL[:60], tasks.SKILLS_RULE, "delegation"):
            self.assertIn(present, one)
        self.loop.agent.config["role"] = "ENGINEER"
        with mock.patch.object(TaskLoop, "computer_text", return_value="the computer"):
            self.assertNotIn("delegation", self.loop.work_system({"id": "t1"}))
        #-- the rest are the run's to load: never the steps' own, never what is in the prompt already
        self.assertEqual([skill["skillId"] for skill in self.loop.on_demand_skills(*tasks.WORK_SKILLS)],
                         ["identity", "workplace-messaging", "verification", "self-reflection"])

    def test_a_run_lists_every_connector_on_demand(self) -> None:
        connectors = mock.Mock(offered=[], mcp_config=mock.Mock(return_value={"slack": {"url": "s"}, "lark": {"url": "l"}}),
                               run_tools=mock.Mock(side_effect=lambda configs, **_: {"tools of": configs}))
        self.loop.agent.connectors = connectors
        for helper in ("memory_helpers", "identity_helpers", "knowledge_helpers", "owner_helpers", "platform_helpers"):
            setattr(self.loop, helper, mock.Mock(return_value=[]))
        self.loop.profile_helper, self.loop.recall_in = mock.Mock(), mock.Mock(return_value=None)
        #-- nothing is picked before the run: the run looks the tools up as it needs them (their index, describe_tool, call_tool)
        self.assertEqual(self.loop.connector_options({"id": "t1"})[2]["connector_tools"], {"tools of": {"slack": {"url": "s"}, "lark": {"url": "l"}}})

    def test_old_review_notes_are_retired_once_and_the_track_record_stays(self) -> None:
        old = self.memory.upsert("review", "Review of Peter: lark callback", "REOPEN; the handler drops events, see logs", 0.9, "review")
        kept = self.memory.upsert("review", "Review of task 6b1", "Peter: ACCEPT; correctness good", 0.9, "review", attrs={"task_id": "6b1"})
        self.assertEqual(self.memory.retire_work_log(), 1)
        self.assertEqual((self.memory.get(old).status, self.memory.get(kept).status), ("retired", "active"))
        self.assertEqual(self.memory.retire_work_log(), 0)


if __name__ == "__main__":
    unittest.main()


class BrowserChoiceTest(PromptSizeTest):
    def test_a_task_runs_without_the_browser_until_its_run_asks_for_it(self) -> None:
        self.assertFalse(self.loop.wants_browser({"id": "t9"}))
        self.memory.set_meta("browser:t9", "1")
        self.assertTrue(self.loop.wants_browser({"id": "t9"}))


class PromptPartsTest(unittest.TestCase):
    def test_a_runs_standing_prompt_is_broken_down_by_kind(self) -> None:
        from agent_runtime.inner import prompt_parts

        tool = lambda size: mock.Mock(to_openai_tool=mock.Mock(return_value={"d": "x" * size}))  # noqa: E731
        agent = mock.Mock(static_system_message="s" * 100, tools_map={"terminal": tool(10), "browser_click": tool(20), "memory_search": tool(30),
                                                                     "slack_send": tool(400), "slack_search": tool(50)})
        parts = prompt_parts(agent, {"memory_search"})
        self.assertEqual((parts["system"], parts["mcp_count"]), (100, 2))
        self.assertGreater(parts["mcp_tools"], parts["our_tools"])
        self.assertTrue(parts["mcp_largest"].startswith("slack_send"))
